/*
 * `tgd boot`'s switch to SELinux permissive, after every boot gate (docs/safety.md,
 * I8; why: docs/architecture.md). DJI's `setenforce 0` is reachable only through
 * its ADB-enable handler, so this clears the enforce byte through /dev/mem, which
 * dji_services may map, as the host does (selinux.ts). RAM only.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

#include "tgd.h"

#if defined(TG_G2_SELINUX_BUILD_COUNT) && TG_G2_SELINUX_BUILD_COUNT > 0
static int g2_build_index(const char *build) {
    static const char *const builds[] = TG_G2_SELINUX_BUILDS;
    char b[128];
    snprintf(b, sizeof b, "%s", build ? build : "");
    char *bar = strchr(b, '|');
    if (bar) *bar = 0;
    char *s = b;
    while (*s == ' ' || *s == '\t') s++;
    size_t n = strlen(s);
    while (n && (s[n - 1] == ' ' || s[n - 1] == '\t')) s[--n] = 0;
    for (int i = 0; i < TG_G2_SELINUX_BUILD_COUNT; i++)
        if (!strcmp(s, builds[i])) return i;
    return -1;
}

/* Goggles 2: selinux_enforcing is a 32-bit word at a build-scoped address; only the contract's
 * enforce value is written to permissive. The boot payload usually switched it already. */
static int g2_selinux_boot_permissive(void) {
    static const uint32_t addrs[] = TG_G2_SELINUX_ADDRS, enforce[] = TG_G2_SELINUX_ENFORCE,
                          permissive[] = TG_G2_SELINUX_PERMISSIVE;
    char build[128];
    plat_prop_get("ro.dji.build.version", build, sizeof build);
    int idx = g2_build_index(build);
    if (idx < 0) {
        tgc_log('W', "tgd", "boot: Goggles 2 build %s has no SELinux switch; left alone", build);
        return -1;
    }
    char p[TGC_PATH_MAX];
    P(p, TG_PATH_DEV_MEM);
    int fd = open(p, O_RDWR | O_SYNC | O_CLOEXEC);
    if (fd < 0) {
        tgc_log('W', "tgd", "boot: cannot open %s: %s", TG_PATH_DEV_MEM, strerror(errno));
        return -1;
    }
    long page = sysconf(_SC_PAGESIZE);
    uint32_t a = addrs[idx], base = a & ~(uint32_t)(page - 1);
    size_t len = (a - base) + 4;
    uint8_t *m = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, (off_t)base);
    if (m == MAP_FAILED) {
        tgc_log('W', "tgd", "boot: cannot map 0x%x: %s", (unsigned)base, strerror(errno));
        close(fd);
        return -1;
    }
    uint32_t word = *(volatile uint32_t *)(m + (a - base));
    int rc = -1;
    if (word == permissive[idx]) {
        tgc_log('I', "tgd", "boot: SELinux already permissive (Goggles 2 selinux_enforcing at 0x%x)", (unsigned)a);
        rc = 0;
    } else if (word == enforce[idx]) {
        *(volatile uint32_t *)(m + (a - base)) = permissive[idx];
        tgc_log('I', "tgd", "boot: SELinux permissive (Goggles 2 selinux_enforcing at 0x%x)", (unsigned)a);
        rc = 0;
    } else {
        tgc_log('W', "tgd", "boot: Goggles 2 selinux_enforcing at 0x%x is 0x%x, not the contract value; left alone",
                (unsigned)a, (unsigned)word);
    }
    munmap(m, len);
    close(fd);
    return rc;
}
#else
static int g2_selinux_boot_permissive(void) {
    tgc_log('W', "tgd", "boot: no Goggles 2 SELinux switch in the contract; left alone");
    return -1;
}
#endif

int selinux_boot_permissive(void) {
    if (tgd_layout_data()) return g2_selinux_boot_permissive();
    static const uint32_t addrs[] = TG_SELINUX_STATE, sigs[] = TG_SELINUX_SIGNATURE;
    char p[TGC_PATH_MAX];
    P(p, TG_PATH_DEV_MEM);
    int fd = open(p, O_RDWR | O_SYNC | O_CLOEXEC);
    if (fd < 0) {
        tgc_log('W', "tgd", "boot: cannot open %s: %s", TG_PATH_DEV_MEM, strerror(errno));
        return -1;
    }
    long page = sysconf(_SC_PAGESIZE);
    int rc = -1;
    for (int i = 0; i < TG_SELINUX_STATE_COUNT && rc < 0; i++) {
        uint32_t a = addrs[i], base = a & ~(uint32_t)(page - 1);
        size_t len = (a - base) + 4 + TG_SELINUX_ENFORCE_OFFSET;
        uint8_t *m = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, (off_t)base);
        if (m == MAP_FAILED) {
            tgc_log('W', "tgd", "boot: cannot map 0x%x: %s", (unsigned)base, strerror(errno));
            continue;
        }
        uint32_t word = *(volatile uint32_t *)(m + (a - base));
        for (int s = 0; s < TG_SELINUX_SIGNATURE_COUNT; s++) {
            if (word != sigs[s]) continue;
            *(volatile uint8_t *)(m + (a - base) + TG_SELINUX_ENFORCE_OFFSET) = 0;
            tgc_log('I', "tgd", "boot: SELinux permissive (selinux_state at 0x%x)", (unsigned)a);
            rc = 0;
            break;
        }
        munmap(m, len);
    }
    close(fd);
    if (rc < 0) tgc_log('W', "tgd", "boot: no known selinux_state address matched");
    return rc;
}
