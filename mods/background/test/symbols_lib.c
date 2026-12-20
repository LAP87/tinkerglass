/* Stand-in for G2 libew_gls.so: only the ZV900 bitmap getter and Reload exist.
 * SPDX-License-Identifier: AGPL-3.0-or-later */
__attribute__((visibility("default"))) long ZV900Resources_GetBackgroundExternalBitmap(void *self) {
    (void)self;
    return 42;
}
__attribute__((visibility("default"))) void DuBitmapExternBitmap_Reload(void *bitmap) { (void)bitmap; }
