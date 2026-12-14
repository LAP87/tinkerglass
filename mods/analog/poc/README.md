# Tinkerglass Analog for Goggles N3 · video replay POC

Play a Raven recording through **Tinkerglass's own Analog decoder**. The Linux
build runs without goggles. The ARM64 build has the same file output and an
experimental N3 display mode. **No live reception, installer or firmware changes
are included.** Hardware playback remains unverified. Use on the bench only.

## Try it on Linux or WSL

Run from the root of this checkout. Python 3 and a C compiler build the viewer.
FFmpeg is optional for converting the output to PNG.

```sh
python3 mods/analog/poc/build.py
cd out/n3-poc
python3 ../../mods/analog/poc/bars.py ntsc --fmrec > ntsc.fmrec
./analog-view-host --fmrec ntsc.fmrec > ntsc.nv12
ffmpeg -v error -f rawvideo -pix_fmt nv12 -video_size 1920x1080 \
  -i ntsc.nv12 -frames:v 1 -y ntsc.png
```

Look for white, yellow, cyan, green, magenta, red, blue, grey and black from
left to right. The default 4:3 image is 1440 pixels wide with 240 pixels of
black on either side. Use `--wide` for a 16:9 source.

```sh
python3 ../../mods/analog/poc/bars.py pal | ./analog-view-host --fm-s8 - > pal.nv12
./analog-view-host --fmrec --video rec.fmrec > clip.nv12
```

Replace `rec.fmrec` with a recording you already have. For NTSC, preview a
clip with `ffplay -f rawvideo -pixel_format nv12 -video_size 1920x1080 -framerate 60000/1001 clip.nv12`.
Use `-framerate 50` for PAL. Raw output has no timestamps. Dropped fields
shorten playback. A long clip produces about 156–186 MB/s of raw video.

## What changed

| Raven N3 observation | Tinkerglass change |
|---|---|
| [FM_S8 samples](https://github.com/LAP87/raven/blob/150219d/device/rk_cvbs_stream.h#L19-L24) are already FM-demodulated. | [fm_cvbs_demod.c](../view/fm_cvbs_demod.c) converts signed bytes to Q13 radians and feeds the existing sync, colour and field decoder without taking another phase difference. |
| [Raven recordings](https://github.com/LAP87/raven/blob/150219d/host/raven_analog/fmrec.py) include absolute sample positions. | [fm_video.c](../view/fm_video.c) passes known gaps to the decoder and restarts on a backwards jump or a jump longer than a second. It waits for a complete locked field before displaying again. |
| [Raven's N3 output](https://github.com/LAP87/raven/blob/150219d/tinkerglass/twotoz_analog/video0_plane.h#L270-L317) keeps the panel timing. Its [scaler](https://github.com/LAP87/raven/blob/150219d/tinkerglass/twotoz_analog/video0_scale.h#L235-L265) centres the picture. | [screen.c](../view/screen.c) can submit complete 1920×1080 NV12 pictures at the existing refresh rate. Both builds render with a 2048-byte stride. The host strips row padding on output. |
| Raven draws its own menu. | The panel mode asks Tinkerglass `core.display` to keep UI controls visible and leaves the joystick with the UI. No channel bar is opened during replay. |

The two input options enter [analog_view](../view/view.c) before its receiver or
service startup. The standalone build links only the playback subset. Both use
the same [field filter and scaler](../view/picture.c). A recording already
contains a single combined video stream. It cannot verify antenna selection,
channel scanning, live transport, latency or the aircraft menu.

## Input and output

```text
analog-view-host (--fmrec|--fm-s8) [--frame|--video|--panel] [--wide] FILE|-
```

* `--fmrec` reads little-endian records of a 64-bit absolute sample index, a
  32-bit sample count, a 32-bit info word and that many FM_S8 bytes. Truncated
  records return an error. The info word is ignored.
* `--fm-s8` reads headerless signed bytes at 15.36 MS/s, 127 units per π radians.
  Supply the payload only. Phase samples, complex I/Q and transport packets
  need a different reader.
* Use `-` for standard input. The default `--frame` emits the last complete
  locked field as one 3,110,400-byte NV12 picture. `--video` emits one picture
  per accepted field. Diagnostics go to stderr. No locked field means failure.

## Android ARM64

Build from the checkout root with an Android NDK, e.g. r27b.

```sh
python3 mods/analog/poc/build.py --ndk "$ANDROID_NDK_HOME"
```

The result is `out/n3-poc/analog-view-arm64` targeting API 28. The same
`--frame` and `--video` options work without a display session. For an existing
Tinkerglass development session on N3, the optional playback command is
`./analog-view-arm64 --fmrec --panel rec.fmrec`.

The panel path requires the [N3 profile](../contract.json) for `e3t_zv300`,
01.00.0900 build `29024`, a matching display HAL and a fresh acknowledgement
from `core.display`. A stock N3 lacks this Tinkerglass service. The POC does
not install it. Other builds are excluded. There is no fallback to G3 timing.
The viewer releases the display at EOF, on interruption or after two seconds
without another valid field. File playback is paced, stdin follows the sender.

## Evidence to collect

The Linux simulation produced 13 NTSC and 12 PAL pictures from 16 synthetic
fields each. Raw and record-wrapped NTSC produced identical last pictures.
The simulation also recovered after a missing sample range and two index
discontinuities. These are software results only.

For a real recording, report the firmware version and build, format, stderr
summary and whether colour, framing and sync match the same recording in Raven.
For a panel run, also note the callback count, visible UI and return to the
previous view. Omit serial numbers and private footage.

Based on the [LAP87 Raven N3 port](https://github.com/raven-analog/raven/pull/24)
and [Tinkerglass 93a7c08](https://github.com/tinkerglass-org/tinkerglass/tree/93a7c08).
See [NOTICE](../../../NOTICE), [LICENSE](../../../LICENSE) and
[OpenDJI's MIT notice](../view/LICENSE.OpenDJI).
