# Platform compatibility

Use the detected platform ID when selecting a bundle or declaring a mod's
supported firmware. The [firmware contract](../contract/firmware.json) determines
what this build supports. The O4 column describes [proposed support](https://github.com/oxyp1e/tinkerglass/blob/54580352ef7a42bbf03ff796253b9d0e5a184f7e/contract/firmware.json) for the
**air unit**. Pairing goggles with an O4 aircraft does not change their platform.

| Feature | Goggles 3 (`zv902`) | Goggles N3 (`zv300`) | Goggles 2 (`zv900`) | O4 Air Unit (`za530`, proposed) |
|---|---|---|---|---|
| Firmware | `01.00.1600` supported | `01.00.0900` and `01.00.1500` supported | `01.12.0000` (build `10.00.81.84`) and `01.15.0000` (build `10.00.81.98`) supported; other builds read-only | `01.00.0400` proposed, absent from this build |
| Mod interface | Goggles menu and web app | Goggles menu and web app | Goggles menu (`tg`/ADB; no USB mode) and web app | Headless services, no goggles menu |
| Wi-Fi and Bluetooth | Both present | Neither available to mods on the tested unit | Wi-Fi present (`bcmdhd`); Bluetooth unverified | Unverified |
| Display | 1920 × 1080 per eye, up to 100 Hz | Single 1920 × 1080 LCD, up to 60 Hz | 1920 × 1080 per eye, up to 100 Hz | No local display |
| Video output | Shared UI uses a 2048-byte NV12 stride at 1920 pixels | VOP 0, 256-byte row alignment, 2048-byte NV12 stride at 1920 pixels | UI plane supported; direct VIDEO0 fullscreen video plane validated by the analog mod on `10.00.81.98` | No goggles video plane |
| Sound | Piezo buzzer | Piezo buzzer, no speaker or headphone output observed | WAV UI sounds through `audio_play`; no buzzer path for clicks | Unverified |
| Head tracking | MCU attitude stream through the hub | MCU attitude stream through the hub, also without a drone | FlyCtrl GFLY log through the hub (`fg_pm` hold while subscribed); no DUSS route | No headset |
| SELinux during a session | Permissive | Permissive on `01.00.1500`, enforcing on `01.00.0900` | Permissive through the build-scoped 32-bit switch (`10.00.81.84` and `10.00.81.98`) | Separate domain policy proposed |
| Install | Versioned directories under `/vendor/tinkerglass` | `01.00.1500`: versioned directories, as on the Goggles 3; `01.00.0900`: flat vendor files and `/data/tinkerglass/current` | Versioned directories under `/data/tinkerglass`; no `/vendor` writes or remounts | Installation proposed |
| Start at power-on | Optional | Optional, off after installation | Optional, off after installation | Unavailable |
| tinkerglass USB mode | Available | Available on `01.00.1500`, unavailable on `01.00.0900` | Unavailable | Unverified |

On the N3, `01.00.0900` uses `dji_blackbox` to enable ADB and reach `dji_services`. `01.00.1500` rejects
`dji_blackbox` commands (`status 0xd6`, a path whitelist); there the host enables root ADB
through the stock DCS/sys_perf root path (a tar imported through DCS and a stock sys_perf hook
that runs a small switch script), then uses the normal ADB control link. SELinux on
`01.00.1500` is made permissive by loading a patched copy of the unit's own policy, which every
install carries; on `01.00.0900` it stays enforcing.

New work targets `01.00.1500`. `01.00.0900` keeps the path it has: it stays enforcing, and new mod
releases may require `01.00.1500` while the older ones stay installable.

## Porting a mod

- Check the mod's dependencies as well as its firmware range. A network mod
  that needs a Wi-Fi hotspot cannot use the N3's USB network interface as a
  drop-in replacement.
- For display buffers, calculate stride in **bytes**. On the N3 a 384-pixel
  ARGB8888 row occupies 1536 bytes and is already aligned. A 336-pixel row
  occupies 1344 bytes and needs padding to 1536 bytes.
- On the Goggles 2, use the contract's `keys_g2` input model (Back button and
  `cyttsp5_mt` touchpad) rather than the Goggles 3 joystick key codes, and do
  not assume a USB mode, `core.link` in the session, or a writable `/vendor`.
- Keep install and session decisions in the [host backend](../host/core/src/backend.ts).
  Use its capabilities to decide whether to offer USB mode or a rollback.
- `tg dev check --target=g2` checks a mod against the Goggles 2 profile.

## References

The [architecture guide](architecture.md) describes the three goggles layouts.
See [hardware validation](safety.md) for the limits of testing, the
[UI implementation](../device/lib/ui/ui.c) for stride, DJI's
[Goggles 3](https://www.dji.com/goggles-3/specs),
[Goggles N3](https://www.dji.com/goggles-n3/specs) and
[Goggles 2](https://www.dji.com/goggles-2/specs) specifications for display
details, and the [OpenN3Display v0.4.2 hardware notes](https://github.com/nitinbngowda/OpenN3Display/blob/v0.4.2/docs/HARDWARE_AND_HEADTRACKING.md)
for observations on one N3.
