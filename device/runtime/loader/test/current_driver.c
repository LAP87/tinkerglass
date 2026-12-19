/* Host driver for TG_CURRENT_DIR: prints tgc_current_dir(), the loader's file paths and a config
 * value read through the schema under the current directory.
 * SPDX-License-Identifier: AGPL-3.0-or-later */
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>

#include "../loader.c"

int main(void) {
    char p[TGC_PATH_MAX], v[64];
    printf("current=%s\n", tgc_current_dir());
    host_path_for("core.display", TG_PATH_KIND_FILES, NULL, p, sizeof p);
    printf("core=%s\n", p);
    host_path_for("demo", TG_PATH_KIND_FILES, NULL, p, sizeof p);
    printf("mod=%s\n", p);
    host_path_for("demo", TG_PATH_KIND_CONFIG, NULL, p, sizeof p);
    printf("config=%s\n", p);
    int n = host_cfg_for("demo", NULL, "key", v, sizeof v);
    printf("value=%s\n", n >= 0 ? v : "-");
    return 0;
}
