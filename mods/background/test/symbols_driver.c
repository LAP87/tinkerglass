/* Host driver for bitmap.h symbol fallback: argv[1] is a library exporting the G2 getter.
 * SPDX-License-Identifier: AGPL-3.0-or-later */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>

#include "../bitmap.h"

static void *sym(void *handle, const char *name) { return dlsym(handle, name); }

int main(int argc, char **argv) {
    if (argc < 2) return 2;
    void *lib = dlopen(argv[1], RTLD_NOW | RTLD_GLOBAL);
    if (!lib) { fprintf(stderr, "%s\n", dlerror()); return 2; }
    void *fn = bg_lookup_bitmap_getter(sym, RTLD_DEFAULT);
    if (!fn) return 1;
    long (*call)(void *) = (long (*)(void *))fn;
    printf("%ld\n", call(NULL));
    return dlsym(RTLD_DEFAULT, BG_BITMAP_RELOAD) ? 0 : 3;
}
