# Goggles 2 (`zv900`) analog receive path — status

The Goggles 2 Pigeon radio uses CEVA X1643/XC4500 DSPs, not the Sparrow2 radio
used by the Goggles 3/N3 analog mod. The OpenDJI patcher now auto-detects both
Pigeon `cp.img` layouts (`wm169` 10.00.81.84 and `za530` 10.00.81.98/39158),
rejects mixed layouts, and was live-validated on the `10.00.81.98` (Android
39158) bench unit's own active `za530` container (`--cp-img` still selects the
wm169 container when needed). A complete receive-only G2 solution is published
in OpenDJI on branch `perf/g2-analog-60fps-stable` (latest `9d48e0a`):
`docs/guides/g2-analog.md` and
`findings/sdr/g2-pigeon-analog-rx-and-display.md`
(`2026-12-31-live-dmi_10_tx-priority-fix-90-s-strict-gate-and-600-s-soak`
and `2027-01-01-live-strips-8-strict-gate-pass`).

## Validated G2 solution (host-assisted, receive-only)

- **Volatile custom images.** Offline patch of the unit's stock Pigeon images
  (`normal_adb_plain`, `cp_analog_plain`, `info_plain`) loaded through host LK
  mode 0; no permanent firmware/partition/`/system`/`/vendor` writes and
  `/cali` read-only. The CP image installs the read-only RTA7 IQ-ring hook,
  makes the RXDFE ring write-back cacheable, freezes the X164 AGC updates, and
  lowers `DMI_10_TX` task priority 24 -> 30 (leaving stock HLC 27). The
  priority fix is required for continuous streaming: at priority 24 the
  busy-polling hook starved CP channel tasks until the DMI message pool
  exhausted (`p_out_sig` NULL assertion after ~70–100 s). The active `za530`
  image was built from the unit's own `/tmp/opencode/g2_vendor_39158/cp.img`
  (`cp_analog_plain.img` SHA-256 `1caa2b3c…`, 6,318,496 B) with `--freq 5658
  --lock-5g8-search --freeze-agc` and locked at 5658 MHz (`lock=1`).
- **Stream and display.** Phase-I8 15.36 MSPS sender `cont wake budget=8
  wakecredit credits=4 idlenap`, daemon with `--ntsc --phase-i8 --pq sharp
  --deemph off --despiker off`, bit-exact fast blit, bounded 1.5/2.0 ms gap
  repair, and `mod_display_hook` + `mod_g2_video0` pushing NV12 VIDEO0 with a
  2048-byte stride under the stock UI. Audio/inactivity sounds muted; stock
  Pigeon and `dji_glasses` restored after the bench run. Stopping Pigeon's
  single-core stock `console_hb` removes the ~5.07 s fork burst that used to
  build a 70–84-half RTA7 backlog. Rolling strips (`--strips 8` +
  `g2-video0-inplace`) are opt-in; the mod retries torn band reads immediately
  and the strip-aware monitor defers closing a field on torn old-field bands.
- **Verified 2026-12-31 (LIVE, wm169/full-frame + soak):** 60 s and 90 s
  strict gates passed at ~59.9–60 fps with zero placement/corruption
  anomalies; a 600 s strict gate passed with 35,893 canvas frames, 59.92 fps
  field-ID rate, 59.93/s published, VIDEO0 59.825/s over 596.7 s,
  `gap_len_held=0`, `gap_unavailable=0`, `gap_stat.unverified=0`,
  `gap_stat.fuse=0`; Pigeon stayed up 779 s with no CP crash and the CP
  message pool free space matched baseline.
- **Verified 2027-01-01 (LIVE, strips-8/in-place, both containers):**
  - wm169 (`strip_strict60_consolehb2.json`): canvas 59.93 fps (3597 fields),
    published 59.951/s, VIDEO0 strips 59.944 fields/s over 60,974 ms,
    `anomalies=0`, `disp_frames=0`, `corrupt_frames=0`, `disp_valid_min=15`,
    `strip_missing=0`, `strip_incomplete=0`, `strip_retries=0`,
    `strip_repairs=16`, `gap_unavailable=0`, sender `ovr_sum=0`, `bk_max=39`,
    `to=0`.
  - active za530 (`strip_strict60_za530_3.json`): canvas 59.94 fps (3597
    fields), published 59.934/s, VIDEO0 strips 59.939 fields/s over
    60,745 ms, `anomalies=0`, `disp_frames=0`, `corrupt_frames=0`,
    `disp_valid_min=15`, `strip_missing=0`, `strip_incomplete=0`,
    `strip_retries=0`, `strip_repairs=31`, `gap_len_held=1` unchanged,
    `gap_unavailable=0`, `gap_stat.unverified=4`/`fuse=0` unchanged, sender
    `ovr_sum=0`, `bk_max=38`, `to=0`, `ring_ms_max=12.6 ms`.
  A first volatile LK load can transiently race the stock
  `dji.sdrs_agent`/USB re-enumeration and end in a stock re-flash; the same
  transient occurred with the unpatched stock `za530` image and a retry stayed
  online.
- **Latency boundary and residual outlier.** Full-frame live `age_us` (canvas
  ready to push) averaged ~8.5 ms (max 19–27 ms). The offline latency model
  gives full-frame worst 32.85 ms and strips-8 worst 24.49 ms at the measured
  9.992 ms panel; optical glass-to-glass below 25 ms remains unmeasured
  without a synchronized high-speed camera or photodiode. A rare host/E3T USB
  backpressure outlier (`ovr=101`, `bk=105`, `usb_wait_ms=185` with
  `console_hb` absent) was seen under observer polling; a follow-up E3T
  daemon revision adds a separate status thread, real-time thread priorities,
  a 32-deep phase URB ring and a 2 MiB phase ring to absorb such transient
  stalls.

## Remaining work for a Tinkerglass mod

The current `mods/analog` supports only G3/N3 (Sparrow2). G2 needs a separate
integration because the Pigeon CP image is loaded via host LK fastboot and
returns to stock on a CP reboot; the G2 data-only runtime has no USB mode and
its compatibility rules reject `/dev/mem`/`devmem`, `/vendor`/boot writes and
`/dev/usb-ffs` artifact strings; full-screen VIDEO0 applications are not yet
validated in the G2 runtime. In addition, the Tinkerglass G2 runtime accepts
only build `10.00.81.84` (`01.12.0000`), while this bench unit is
`10.00.81.98` (`01.15.0000`), so its runtime refuses the unit read-only until
that build is added and validated. The follow-up is to certify the G2
video-plane path in the mod SDK, agree a supported host-assisted (or verified
runtime) Pigeon bringup flow, port the G2 daemon/channel/UI into preload/bins,
add the 81.98 build to the runtime contract after validation, and re-run the
strict 60 fps gate, long soak and optical latency measurement before declaring
`zv900` in `mod.json`.
