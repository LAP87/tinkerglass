// SPDX-License-Identifier: AGPL-3.0-or-later
/* FM_S8 is composite video after the FM discriminator. Use Analog's decoder,
 * field filter and scaler without starting the receiver or changing its settings. */
#include "fm_video.h"
#include "fm_cvbs_demod.h"
#include "picture.h"
#include "screen.h"
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#ifdef __ANDROID__
#include <sys/system_properties.h>
#include "tg_analog_contract.h"
#endif

#define FM_S8_RATE 15360000u
_Static_assert(FIELD_W == CVBS_OUT_W && FIELD_H == CVBS_OUT_H_MAX, "field size");

typedef struct {
    fm_cvbs_demod_t d;
    field_t f;
    scaler_t scaler;
    calm_t calm;
    parity_t parity;
    int next_lower;
} player_t;

static volatile sig_atomic_t stopped;
static void stop(int sig) { (void)sig; stopped = 1; }

static int64_t now_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

typedef struct {
    int fd, fmrec, have_index;
    uint64_t next;
    uint32_t remaining;
    unsigned gaps, restarts;
    int64_t expires;
} input_t;

/* Bound the time a stale picture can hold the display, including when a pipe
 * keeps delivering bytes but the video has lost sync. */
static ssize_t get_bytes(input_t *in, void *buf, size_t count) {
    while (!stopped) {
        if (in->expires) {
            int64_t left = in->expires - now_ns();
            if (left <= 0) { errno = ETIMEDOUT; return -1; }
            struct pollfd fd = { .fd = in->fd, .events = POLLIN };
            int ready = poll(&fd, 1, (int)(left / 1000000) + 1);
            if (ready == 0 || (ready < 0 && errno == EINTR)) continue;
            if (ready < 0) return -1;
            if (stopped) break;
        }
        ssize_t n = read(in->fd, buf, count);
        if (n >= 0 || errno != EINTR) return n;
    }
    errno = EINTR;
    return -1;
}

/* Raven host/raven_analog/fmrec.py: little-endian u64 sample position, u32
 * sample count, u32 info, then count signed bytes. Never allocate per record. */
static uint32_t le32(const uint8_t *b) {
    return b[0] | b[1] << 8 | b[2] << 16 | (uint32_t)b[3] << 24;
}

static ssize_t read_samples(input_t *in, player_t *p, int8_t *buf, size_t cap) {
    if (!in->fmrec) return get_bytes(in, buf, cap);
    if (!in->remaining) {
        uint8_t hdr[16];
        for (size_t pos = 0; pos < sizeof hdr;) {
            ssize_t n = get_bytes(in, hdr + pos, sizeof hdr - pos);
            if (n < 0 || (!n && !pos)) return n;
            if (!n) { errno = EBADMSG; return -1; }
            pos += (size_t)n;
        }
        uint64_t at = le32(hdr) | (uint64_t)le32(hdr + 4) << 32;
        in->remaining = le32(hdr + 8);
        if (!in->remaining || at > UINT64_MAX - in->remaining) { errno = EBADMSG; return -1; }
        if (in->have_index && at != in->next) {
            if (at < in->next || at - in->next > FM_S8_RATE) {
                fm_cvbs_init(&p->d, FM_S8_RATE, 1);
                in->restarts++;
            } else {
                fm_cvbs_skip(&p->d, (uint32_t)(at - in->next));
                in->gaps++;
            }
            p->f.h = 0;  /* wait for a whole field after the gap */
        }
        in->next = at + in->remaining;
        in->have_index = 1;
    }
    ssize_t n = get_bytes(in, buf, cap < in->remaining ? cap : in->remaining);
    if (!n) { errno = EBADMSG; return -1; }
    if (n > 0) in->remaining -= (uint32_t)n;
    return n;
}

#ifdef __ANDROID__
static int running(void) { return !stopped; }

static int native_supported(void) {
    char device[PROP_VALUE_MAX], name[PROP_VALUE_MAX], build[PROP_VALUE_MAX];
    int d = __system_property_get("ro.product.device", device);
    int n = __system_property_get("ro.product.name", name);
    return (d || n) && (!d || !strcmp(device, TG_N3_VIEWER_PRODUCT))
        && (!n || !strcmp(name, TG_N3_VIEWER_PRODUCT))
        && __system_property_get("ro.build.version.incremental", build)
        && !strcmp(build, TG_N3_VIEWER_INCREMENTAL);
}

/* File playback follows the source field rate without touching panel timing. */
static void pace(int64_t *deadline, int h) {
    int64_t now = now_ns();
    int64_t interval = h == 288 ? 20000000 : 16683333;
    if (*deadline < now - interval) *deadline = now;
    if (*deadline > now) {
        struct timespec t = { .tv_nsec = (long)(*deadline - now) };
        nanosleep(&t, NULL);
    }
    *deadline += interval;
}
#endif

static int complete_field(player_t *p) {
    fm_cvbs_demod_t *d = &p->d;
    int previous_h = p->f.h;
    p->f.h = d->out_h;
    if (!d->hsync_locked || !d->v_locked || (d->out_h != 240 && d->out_h != 288)) {
        p->f.h = 0;
        return 0;
    }
    /* The sync just measured describes the field about to start. */
    if (previous_h != d->out_h) {
        memset(&p->parity, 0, sizeof p->parity);
        memset(&p->calm, 0, sizeof p->calm);
        memset(&p->scaler, 0, sizeof p->scaler);
    }
    p->f.lower = p->next_lower;
    p->next_lower = parity_next(&p->parity, d->vs_frac);
    return previous_h == d->out_h;
}

static void draw(player_t *p, screen_buf_t *dst, int width) {
    field_t *f = &p->f;
    const int h = f->h, pad = (PIC_WIDE - width) / 2;
    memcpy(f->y, p->d.out_y, h * FIELD_W);
    for (int c = 0; c < 2; c++) memcpy(f->c[c], p->d.out_c[c], h * FIELD_W / 2);
    memcpy(f->noise, p->d.line_noise, h);
    field_calm(&p->calm, f, 0, h);
    picture_begin(&p->scaler, f);
    picture_across(&p->scaler, f, 0, h);
    memset(dst->y, 16, dst->stride * PIC_H);
    memset(dst->uv, 128, dst->stride * PIC_H / 2);
    picture_down(&p->scaler, f, dst->y + pad, dst->uv + pad, dst->stride, 0, PIC_H);
}

/* Exercise the same padded rows on the host as on the panel. Only raw file
 * output omits the extra bytes at the right of each scanline. */
static int write_packed(const screen_buf_t *b) {
    for (int row = 0; row < PIC_H * 3 / 2; row++)
        if (fwrite(b->y + row * b->stride, PIC_WIDE, 1, stdout) != 1) return -1;
    return 0;
}

int fm_video_main(int argc, char **argv) {
    enum { LAST, VIDEO, PANEL } mode = LAST;
    int width = PIC_W, selected = 0;
    if (argc < 3 || (strcmp(argv[1], "--fm-s8") && strcmp(argv[1], "--fmrec"))) goto usage;
    for (int i = 2; i < argc - 1; i++) {
        if (!strcmp(argv[i], "--wide")) width = PIC_WIDE;
        else {
            if (selected) goto usage;
            if (!strcmp(argv[i], "--frame")) mode = LAST;
            else if (!strcmp(argv[i], "--video")) mode = VIDEO;
            else if (!strcmp(argv[i], "--panel")) mode = PANEL;
            else goto usage;
            selected = 1;
        }
    }
    const char *path = argv[argc - 1];
    if (path[0] == '-' && path[1]) goto usage;
#ifdef __ANDROID__
    int opened = 0;
    int64_t deadline = 0;
    if (mode == PANEL && !native_supported()) {
        fprintf(stderr, "fm-s8: unsupported display profile\n");
        return 2;
    }
#else
    if (mode == PANEL) {
        fprintf(stderr, "fm-s8: --panel requires the Android build\n");
        return 2;
    }
#endif
    int rc = 1, height = 0;
    unsigned fields = 0;
    FILE *src = !strcmp(path, "-") ? stdin : fopen(path, "rb");
    if (!src) { perror(path); return 1; }
    player_t *p = calloc(1, sizeof *p);
    screen_buf_t frame = { .stride = screen_stride(PIC_WIDE) };
    if (mode != PANEL) frame.y = malloc(frame.stride * PIC_H * 3 / 2);
    if (!p || (mode != PANEL && !frame.y)) { perror("allocate"); goto done; }
    if (frame.y) frame.uv = frame.y + frame.stride * PIC_H;
    struct sigaction sa = { .sa_handler = stop };
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    signal(SIGPIPE, SIG_IGN);
    picture_init(width);
    fm_cvbs_init(&p->d, FM_S8_RATE, 1);
    /* A chunk ends within vertical blanking if it crosses a field boundary. */
    int8_t samples[4096];
    input_t input = { .fd = fileno(src), .fmrec = !strcmp(argv[1], "--fmrec") };
    while (!stopped) {
        ssize_t n = read_samples(&input, p, samples, sizeof samples);
        if (stopped) break;
        if (n < 0) { perror("fm-s8 input"); goto done; }
        if (!n) break;
        if (!fm_cvbs_process_fm_s8(&p->d, samples, (uint32_t)n) || !complete_field(p)) continue;
        screen_buf_t *dst = &frame;
#ifdef __ANDROID__
        if (mode == PANEL) {
            if (!opened && screen_open_native(PIC_WIDE, PIC_H, running)) goto done;
            opened = 1;
            if (src != stdin) pace(&deadline, p->f.h);
            int tries = 0;
            while (!(dst = screen_get()) && !stopped && ++tries < 100) usleep(1000);
            if (stopped) break;
            if (!dst) { fprintf(stderr, "fm-s8: display stalled\n"); goto done; }
        }
#endif
        draw(p, dst, width);
#ifdef __ANDROID__
        if (mode == PANEL) {
            if (screen_push(dst)) goto done;
            input.expires = now_ns() + 2000000000LL;
        }
#endif
        if (mode == VIDEO && write_packed(&frame)) goto write_error;
        fields++;
        height = p->f.h;
    }
    if (stopped) { rc = 130; goto done; }
    if (!fields) { fprintf(stderr, "fm-s8: no complete locked field\n"); goto done; }
    if (mode == LAST && write_packed(&frame)) goto write_error;
    if (mode != PANEL && fflush(stdout)) goto write_error;
#ifdef __ANDROID__
    /* Allow the last submission to reach a refresh before releasing VIDEO0. */
    if (opened) {
        usleep(40000);
        screen_stats_t st;
        screen_stats(&st);
        fprintf(stderr, "panel: %u submitted, %u callbacks, %u dropped, %u errors\n",
                st.pushed, st.shown, st.dropped, st.errors);
    }
#endif
    fprintf(stderr, "fm-s8: %u fields, last %s, %dx%d in %dx%d NV12\n",
            fields, height == 288 ? "PAL" : "NTSC", width, PIC_H, PIC_WIDE, PIC_H);
    if (input.fmrec)
        fprintf(stderr, "fmrec: %u gaps, %u restarts\n", input.gaps, input.restarts);
    rc = 0;
    goto done;
write_error:
    perror("write");
done:
#ifdef __ANDROID__
    if (opened) screen_close();
#endif
    if (src != stdin) fclose(src);
    free(frame.y);
    free(p);
    return rc;
usage:
    fprintf(stderr, "usage: %s (--fm-s8|--fmrec) [--frame|--video|--panel] [--wide] FILE|-\n", argv[0]);
    return 2;
}
