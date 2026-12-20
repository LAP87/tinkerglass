/* UI bitmap symbols for live background refresh (resolved at runtime, never linked).
 * G3 exports ZV902Resources_...; G2 exports the same getter as ZV900Resources_...
 * SPDX-License-Identifier: AGPL-3.0-or-later */
#ifndef BACKGROUND_BITMAP_H
#define BACKGROUND_BITMAP_H

#define BG_BITMAP_GETTER_G3 "ZV902Resources_GetBackgroundExternalBitmap"
#define BG_BITMAP_GETTER_G2 "ZV900Resources_GetBackgroundExternalBitmap"
#define BG_BITMAP_RELOAD "DuBitmapExternBitmap_Reload"

typedef void *(*bg_sym_fn)(void *handle, const char *name);

/* G3's getter first; G2's ZV900 name when the G3 symbol is absent. */
static inline void *bg_lookup_bitmap_getter(bg_sym_fn find, void *handle) {
    void *fn = find(handle, BG_BITMAP_GETTER_G3);
    return fn ? fn : find(handle, BG_BITMAP_GETTER_G2);
}

#endif
