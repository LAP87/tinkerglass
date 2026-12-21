# Changelog

What each tinkerglass release changes, and what it adds to the mod SDK and the core modules, so a
mod can require them in its manifest's `sdk` and `requires` ([docs/mods.md](docs/mods.md)).
Newest first.

## Unreleased

### Added

- Runtime: Goggles 2 (`zv900`) data-only runtime: `TG_LAYOUT=data` installs versions under `/data/tinkerglass/v<ver>-<id>` with `/data/tinkerglass/current` (no `/vendor` writes, no remounts, no `boot.rc`), keeps config/data/state/log across rollback/finalize/uninstall, controls the stock UI with `dji.glasses_service`, starts the modded UI in `u:r:dji_glasses:s0` via `runcon`, and pins `TG_CURRENT_DIR` for the loader, cores and apps. Host install/plan/session/web and CLI now use the G2 layout and platform; `tgd-data.test.ts` covers the data tree, G2 boot payload and session.
- Runtime: the G2 `/cache/upgrade_test` payload is generated from the contract: build-gated `selinux_enforcing` 1 -> 0 through `busybox devmem`, stops `dji_audio` with `dji.audio_service=0`, creates `/tmp/boot_music_play_done` and `/cache/mute_sound`, then runs `tgd boot`; it treats a missing G3 `bootmode` node as normal on G2 and re-arms itself. DJI starts the stock boot chime before the saved command loads, so the chime is cut off as soon as that command runs.
- Sounds: Goggles 2 installs default to silence (`sounds.conf` `sound=Off`, `all=1`) when no setting is stored; the in-tree `sounds` mod's `audio_play`/`buzzer_play` interposers mute the WAV UI clicks, warnings and inactivity warning while the modded UI runs.
- Mods: `osd_fonts`, `template` and `crashtest` declare Goggles 2 (`zv900`, firmware `01.12.0000`) support. G2's `libew_gls.so` exports the same EW 11.00 OSD font descriptors, DisplayPort view hooks and `EwFnt*` entry points, and the other two use only the SDK loader/menu/status APIs already used on G2; validated on the bench Goggles 2 (2026-12-20): `osd_fonts` on `v0.5.0-dev-a00e60b7-194120f1` loaded both overlay atlases, live `font` re-applied, and `goggles_font=atkinson` served the four `DuFontOSDFontSize` faces (108 glyphs); `template` and `crashtest` on `v0.5.0-dev-a00e60b7-44394a49` loaded healthy (`crashtest` mode=none). Not yet validated on G2: an aircraft sending an OSD overlay, `uploaded` goggles font, and `crashtest` crash/hang modes.
- Network on Goggles 2: `network` declares `zv900` `01.12.0000`; in the G2 data layout (`TG_LAYOUT=data`) it loads Broadcom `bcmdhd.ko` (no board INI; firmware/NVRAM paths are built into the module), runs the hotspot with BusyBox `udhcpd` instead of `dnsmasq`, and reads hostapd status/signal directly from its control socket because `hostapd_cli` is absent. Validated on the bench Goggles 2 (2026-12-20): hotspot up/down through the UI switch and `tg dev open network` (`bcmdhd` + `udhcpd` + hostapd on channel 36, direct control socket status), join timeout cleanup, and settings restored; a successful join and a client associating remain untested.
- Input and UI on Goggles 2: `core.display` watches the G2 back button (`gpio_keys` KEY_PROG3) as the home-screen console key and hides touchpad events from a hidden stock UI; `tg_ui` reads the back button and `cyttsp5_mt` touchpad gestures (tap OK, swipe directions, two-finger tap Back) and writes the G2 `duss_frame_buffer` plane count at `+0x80`; host `tg dev key`/`tg ui` inject those gestures for the `zv900` platform.
- `core.menu` on Goggles 2: uses the G2 `MxBindableAbstractMenu` data-source offset (`+0x240`), bounded item/action copies (`0x98`/`0x30`) and skips the G3-only `CoreVerticalList_OnSetNoOfItems`/`Postreload` calls.
- Host: a rooted DJI Goggles 2 (`zv900`) on a supported build connects with its data-only runtime; other builds stay read-only and refused before any device change.
- Host: the Goggles 2 contract maps all public ZV900 Android builds to their formal firmware versions (`10.00.81.84` → `01.12.0000`, etc.) and carries its build-scoped SELinux switch (`0x12c85b4`: read enforce 1, write permissive 0), used by the host connection and the G2 boot payload only at that build's expected word; only `10.00.81.84` has a verified runtime, other builds are recognized and refused read-only.
- Host: `tg adb` and the web app can prepare root ADB on DJI Goggles 2 (`zv900`) V01.05 in stock USB mode: they recognize the G2 DUML identity, gate on build field 70, create `/data/enable_uvc` through the Wi-Fi network name, restore and confirm the original name, and ask for a power-cycle. Newer G2 firmware is refused before any write. Host-tested with fake USB only; not yet validated on V01.05 hardware.
- Runtime: `TG_CURRENT_DIR` overrides the contract's current version directory for a data-only layout; unset keeps `/vendor/tinkerglass/current`. The loader and core modules use it for files, menu/settings and fonts, and apps launched from `core.menu` inherit it.
- Web app: manual light, dark, and system theme switcher in the header, synced across tabs and sandboxed mod panels.

### Changed

- Host: recognize DJI Goggles 2 (`zv900`); supported builds use the data-only layout and platform-aware manifests/selections, unsupported builds are still refused before any device change instead of applying Goggles 3 firmware values.
- Web app: centralize update, star, and status colors in CSS tokens and share mod icons across catalog and overview.
- Web app: cache verified mod attestations with bounded concurrency, avoid polling settings for hidden mod tabs, and pre-index catalog lookups.

### Fixed

- Goggles 2 parity: `background` resolves the G2 `ZV900Resources_GetBackgroundExternalBitmap` getter, `core.link` is skipped in the data layout (no USB mode), and `core.hub` serves `TG_HUB_TOPIC_IMU` by tailing the FlyCtrl GFLY log (`0x4A4D`, 200 Hz decimated to 100 Hz) with an `fg_pm` runtime-PM reference while subscribed instead of the unavailable DUSS route. `sounds` no longer starts its melody worker on G2 (its `BuzzerManager::playBack` is a stub; the UI uses `audio_play`), and docs/tests cover the G2 paths. Goggles 2 has no front cameras or Real View, so `core.display`'s double-tap filter stays G3-only and the `double_tap` setting has no effect on G2. Validated on the bench Goggles 2 (2026-12-20, `v0.5.0-dev-a00e60b7-194120f1`): background live refresh, no `core.link` start, hub start, sounds Off and a real reboot to a healthy boot session. The GFLY IMU provider was validated on the bench Goggles 2 (2026-12-21, `v0.5.0-dev-18e73a37-dcdfe680`): a subscriber received 50 samples in 0.5 s at 100 Hz with no gaps or dropped samples from `GFLY048.DAT`, the helper held and released the `fg_pm` runtime reference, and the tailer stopped after the last subscriber; long runs and file rotation remain to be validated.
- Goggles 2 review fixes: `uninstall --purge` keeps a busy version and removes the rest of the data tree, `tgd arm` requires an installed current version, the G2 boot payload still invokes `tgd boot` when its preliminary SELinux read/write fails, status reports the layout explicitly, and the web app refreshes the connected platform/firmware on reconnect and restore; long `TG_CURRENT_DIR` overrides and menu/icon/hub paths no longer truncate silently, G2 touch slots start off-contact, the GFLY helper's `fg_pm` writes truncate the previous value, and the DUML header CRC is checked before waiting for a frame.
- Host: resolve installed mod panels, local mod files and panel assets under the connected model's version root, so Goggles 2 reads them from `/data/tinkerglass` instead of `/vendor/tinkerglass`; the Developer page names the G2 data root.
- `tg_ui_open`, `tg_ui_open_popup` and `tg_ui_open_popup_at` load the shared palette when they open,
  so the OSD of the analog and Doom mods follows the theme, not only the console.

### SDK 1.4.0

- `tg_style` in [tg_palette.h](device/sdk/tg_palette.h) and `tg_ui_set_style`: a theme can change the
  shapes that `tg_ui` draws, not only its colors: squarer corners, bevelled edges, a band behind
  headings, check boxes for switches, trackbars for sliders, and a separate color for dialogs and
  lists (for a translucent card). A palette file of version 2 carries the style after the palette;
  `tg_ui_load_palette` reads both versions. A style of zeros is the toolkit's own look. A file without a
  style, or its removal, takes back only a style that came from a file, not one from `tg_ui_set_style`.

### SDK 1.3.0

- `tg_ui_open_canvas` in [tg_ui.h](device/lib/ui/tg_ui.h): the fonts and a canvas without the
  screen or the buttons, e.g. for an overlay card.

### SDK 1.2.0

- `cfg_get_many` on `tg_host` reads multiple config keys from one config-file revision atomically.
- Added [tg_palette.h](device/sdk/tg_palette.h), `tg_ui_set_palette`, and `tg_ui_load_palette` with
  16 shared UI palette roles backed by `<run>/ui/palette` (managed by `tgd` and cleared on session
  start).
- Restyled warning/error log rows, Home alerts, and diagnostic detail modals onto a protected dark
  surface (`#0c1416`) with a colored left stripe and high-contrast text so diagnostics stay
  legible under any theme.

### core.settings 1.6.0

- The Home header shows the build version first (`v0.5.0-dev-f4b441e  ·  Up 17m  ·  Data 10% used`).
- `tg_ui`'s header status may use the space a short title leaves free, not only half the pane width,
  so the storage text is no longer cut off.
- A rail tab with a status dot draws the dot at the tab's right edge, after the value, not before
  it; the value sits 4 px lower, nearer the label's baseline.

### core.settings 1.5.0

- Follows the style of a version 2 palette file, as it follows the palette.
- An `enum` setting can have 16 options (12 before); the list scrolls after 8. The control
  protocol's schema answer and the runtime's option storage hold the longest permitted list
  (16 options of 60 characters).
- A danger question (reboot, power-off, permanent disable) gets no title band: its title keeps
  the palette's text color.

### core.settings 1.4.0

- Syncs `<run>/ui/palette` via `tg_ui_load_palette`, coloring the console live and restoring the
  original palette when removed.

### Web app

- Repositories that share a mod ID share one mod card, with a repository dropdown above the version
  dropdown. Cards name the owner of mods outside tinkerglass-org, mark untrusted releases, warn when
  a release replaces an installed mod from another repository, and list untrusted mods last under
  their own heading.

## 0.4.0 - 2026-12-14

### Added

- Mods: Analog (analog FPV video on the goggles' own radio, with reception HUD, recording and a
  channel quick bar; beta), Network (join a Wi-Fi network or open a hotspot; beta), ScreenCast
  (the goggles' view on a PC over USB or the network; beta), Aircraft List (hide rows of Select
  Aircraft).
- Analog mod:
  - 16:9 and Native 2x (1280x960) picture shapes.
  - The radio follows the signal level itself (fast gain).
  - 4-antenna combining runs on the radio's CP core.
  - Weak-signal filters on by default and a steadier picture at the edge of range.
  - The 2.4 GHz remote module is silenced while it runs.
  - Recordings last as long as the flight.
  - The HUD shows the goggles' battery, with a choice of layout and placement.
- `tg screencast` starts and stops a network cast; `tg ui` drives the goggles' console by state
  (`go`, `set`, `expect`, `run`).
- Mod manifest schema 3 (maturity, authors, SemVer `sdk` range), standalone mod release archives and
  schemas for mod and release metadata; a mod brings its own constants (`contract.json`), protobuf
  schemas and code for another processor.
- Mod proxy: a caching proxy for GitHub mod releases with provenance attestations, JWT-protected
  admin endpoints and CLI, and an OpenAPI specification ([docs/mod-proxy.md](docs/mod-proxy.md)).
  `tg web` uses the public proxy unless given `--local-proxy`.
- Web app: install an older version in developer mode; the build's version in the footer; the
  final check in the overview.
- Alpha, beta and stable maturity; beta mods are shown by default.

- Console: a power-off action for the goggles, UP/DOWN wrap at the ends of a list, navigation
  hints as keycaps, button sounds, ON/OFF words and a Saved pill.
- `tg dev snap` shows what the panel shows, video included; `pnpm test` fails a file that leaves a
  process behind.

### Changed

- The settings app is a five-key console with a Home page and one Mods list with a page per mod.
- Boot: a boot counts as good at its first healthy UI; where SELinux stays enforcing, tg and the
  web app connect and refuse only what needs permissive; firmware 01.00.0900 and 01.00.1500 listed
  as untested.
- Install: idle versions are deleted at once, one install receipt, the data tree lives in
  `/data/tinkerglass`; a RAM try is refused when space is short; uninstall finishes a version left
  in use and removes `/data/local/tmp/tinkerglass*`.
- Sounds mod renamed from "Button sounds" and applies volume and Off to every buzzer sound.
- Mod release archives built with an older SDK of the same major are accepted.
- Core modules moved to `device/core`.
- Capitalization of mod names, the tinkerglass name and the footer harmonized; the Discord links
  point to the new invite; the development banner links the main site and notes the marketplace.
- `tg dev build` compiles in parallel and caches objects; local builds are versioned
  `<version>-dev-<commit>`.

### Fixed

- Mod releases: bounded archive inflation; imported protobuf schemas are hashed.
- Web: ADB handshake bounded and retried once; one reconnect at a time.
- `tgd`: index lines of only spaces are skipped; a boot with a failed SELinux switch stays stock;
  the data tree stays out of `/data/vendor`.
- core.display: per-pixel GUI alpha under a lease stays at 255; a badge or popup that goes or
  changes repaints its parent area.
- OSD fonts: a replaced upload is loaded again.
- Analog: "No video signal" goes when the picture's lines arrive.
- UI toolkit: rectangles are filled by rows.
- Small defects found by static analysis.

### SDK and core modules

#### SDK 1.1.0

- [tg_request.h](device/sdk/tg_request.h): launch requests, one file each.
- [tg_status.h](device/sdk/tg_status.h): a mod's status file.
- Manifest: the `home` and `page` blocks, and `kind` and `state` on a `menu` entry.
- Manifest: at most 32 settings, at most 6 of them `string` (limits `settings_fields`, `settings_strings`).
- Manifest: `page_label` on any `menu` entry that is not hidden (its row's label on the mod's page). It
  replaces `in_settings`, which was only for an app's row on the Settings page and is now ignored.
- [tg_popup.h](device/sdk/tg_popup.h): `tg_popup_write_card` publishes a card-sized image, straight
  or premultiplied (for core.display's overlay card).
- UI toolkit: console panes, icons and the mono font; a pane's `pinned` rows stay at its foot.
- Removed from the UI toolkit: `tg_ui_list`, `tg_ui_note` and `TG_ITEM_LINK` (now `TG_ITEM_SUBMENU`). A
  mod that used them builds again only after porting; mods already built keep working.

#### core.settings 1.3.0

- The console: Home with rows, cards and pills from `home`; Mods, in name order, one page per mod that starts with
  its `app`, `toggle` and `action` entries (`hidden` ones are not listed), then its status card (with
  `page`), its settings and, read-only, its `string` settings; Logs. The Apps and Settings categories are gone:
  nothing starts from the list itself.
- UP and DOWN wrap at the ends of a list; navigation hints are keycaps; the console plays button
  sounds; a goggles power-off action.

#### core.menu 1.1.0

- Launch requests through tg_request.h: several at once, none replacing another.
- The More menu lists only core entries.
- Requests from core.display's console key start the console as a tap does (`TG_LAUNCHED_BY=menu`).
- The More menu entries stay available during liveview (they no longer copy Wireless Streaming's
  enable rule).

#### core.display 1.1.0

- Status pills next to DJI's readouts, from `home.pills`, and the `status_icons` setting.
- The overlay card: a mod holds `run/display/overlay.lock` and publishes [tg_popup.h](device/sdk/tg_popup.h)
  frames in `run/display/overlay`; they show as an always-on picture that never takes a key (analog's
  reception HUD).
- The console key: LEFT on the home screen opens the console; LEFT anywhere else stays DJI's. The
  `console_key` setting turns it off.
- Popups slide in from the right edge.
- The `double_tap` setting: off, DJI's double tap no longer opens Real View (it still closes it).

#### core.link 1.1.1

- `Launch` writes its request through tg_request.h.

## 0.3.0 - 2026-12-06

- Version bump only; same content as 0.2.1. (The OSD fonts re-upload fix, the footer version and
  the development-site deploy merged after the tag and are in 0.4.0.)

## 0.2.1 - 2026-12-06

- Added the OSDFonts mod: replaces the flight OSD overlay's font atlases (typeface and symbols as
  separate settings, Betaflight and INAV character sets, applied live). Font licences ship with it.
- The goggles' own OSD text can be served from an `.ofa` atlas.
- Web app: community section on the landing page, the two-lens mark in the header and favicon.
- The plan never offers a downgrade as an update.
- Bundle budget raised to 3 MiB.
- SDK and core modules: unchanged (SDK 1.0.0).

## 0.2.0 - 2026-12-05

- Power: reboot or switch off the goggles from a host, over the control link (`tgd power`, web app
  developer card); refused when no session runs.
- `tgd`: the battery in the status; a host's stop, reboot or update is not a failed boot start.
- Control link: ts-proto generated code, requests fail promptly when the link is lost, paths with
  empty parts are refused (`//system`, `//vendor` are not writable).
- Web app: settings right after an install, this computer's log, loss of the connection noticed,
  automatic reload on update, steadier layout. `tg adb` prefers the goggles when several DJI
  devices are on the bus.
- Nix flake for the development environment; `tg dev test` detects a running podman engine.
- The site deploys to Cloudflare Workers on tinkerglass.org; the BACK bypass at boot is validated
  on hardware.
- SDK and core modules: unchanged (SDK 1.0.0). core.link serves the power request.

## 0.1.1 - 2026-11-28

- USB mode switch from an init service, part of install and start (`tg dev usb`); `tg-usbd` outlives
  sessions.
- Web app: redesigned mods overview, clearer connect errors.
- Menu icons with premultiplied alpha, transparent background; new PC Display icon; the tinkerglass
  background is the Contours picture with the logo; button sounds default to Wood at 50 %.
- The final check keeps running; only turning on start at power-on waits for it.
- Control link: the hello is bounded as a whole and its timeout says which step stalled.
- core.settings 1.2.0: the More menu entry is "tinkerglass settings"; our entries come first, DJI's
  Wireless Streaming last.

## 0.1.0 - 2026-11-28

First release: a mod platform for the DJI Goggles 3.

- Runtime: `tgd` launcher, supervisor and installer; the always-preloaded loader; `tg-usbd`.
- Tools: `./tg` CLI and the web app (WebUSB, DUML and ADB), with a control link for normal use.
- Mods: PC Display (stream a PC to the goggles over USB; GUI opacity and head tracking recentre),
  Background, Sounds, CrashTest, template.
- Boot: start at power-on (`tg boot on|off|never`), BACK bypass, final check.
- Popup frames and the GUI lease's opacity and keys in core.display.
- SDK 1.0.0 and core modules core.display 1.0.0, core.menu 1.0.0, core.hub 1.0.0.
- core.settings 1.1.0: one settings schema with one writer on the goggles, change notices from the
  loader.
- core.link 1.1.0: serves the control interfaces; settings, files, disk usage, reload and events
  over the control link.
