/* Tiny N3 boot bootstrap, preloaded from flat /vendor/tg_bootstrap.so into a stock
 * dji_services_exec service (/system/bin/dji_glasses). It resolves the current
 * version's flat tgd and replaces this process with it in u:r:dji_services:s0.
 * SPDX-License-Identifier: AGPL-3.0-or-later */
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "tgc.h"

__attribute__((constructor)) static void tg_n3_bootstrap(void) {
    const char *arg = getenv("TG_TGD_ARG");
    if (!arg || !*arg) return;   /* normal dji_glasses: not ours */
    char name[128], bin[TGC_PATH_MAX];
    if (tgc_current_name(name, sizeof name) < 0 || !name[0]) {
        dprintf(2, "tg_bootstrap: no current version\n");
        _exit(127);
    }
    if (tgc_flat_slot(name, "bin/tgd", bin, sizeof bin) < 0) _exit(127);
    /* Do not recurse, and drop the marker before exec. */
    unsetenv("LD_PRELOAD");
    unsetenv("TG_TGD_ARG");
    setenv("TG_N3", "1", 1);
    char *argv[] = { (char *)"tgd", (char *)arg, NULL };
    execv(bin, argv);
    dprintf(2, "tg_bootstrap: exec %s: %s\n", bin, strerror(errno));
    _exit(127);
}
