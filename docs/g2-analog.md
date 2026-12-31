# Goggles 2 (`zv900`) analog receive path — status

The Goggles 2 Pigeon radio uses CEVA X1643/XC4500 DSPs, not the Sparrow2 radio
used by the Goggles 3/N3 analog mod. The validated bench image is built from
the `10.00.81.84` `pigeon_wm169` layout, which matches the live
`10.00.81.98` (Android 39158) unit's own
`/vendor/modem_firmware/pigeon_wm169/cp.img`; pass that container with
`--cp-img` together with the unit's normal/info images (the active `za530`
cp.img layout is still unsupported). A complete receive-only G2 solution is
published in OpenDJI on branch `perf/g2-analog-60fps-stable`:
`docs/guides/g2-analog.md` and
`findings/sdr/g2-pigeon-analog-rx-and-display.md#2026-12-31-live-dmi_10_tx-priority-fix-90-s-strict-gate-and-600-s-soak`.

## Validated G2 solution (host-assisted, receive-only)

- **Volatile custom images.** Offline patch of the unit's stock Pigeon images
  (`normal_adb_plain`, `cp_analog_plain`, `info_plain`) loaded through host LK
  mode 0; no permanent firmware/partition/`/system`/`/vendor` writes and
  `/cali` read-only. The CP image installs the read-only RTA7 IQ-ring hook,
  makes the RXDFE ring write-back cacheable, freezes the X164 AGC updates, and
  lowers `DMI_10_TX` task priority 24 -> 30 (leaving stock HLC 27). The
  priority fix is required for continuous streaming: at priority 24 the
  busy-polling hook starved CP channel tasks until the DMI message pool
  exhausted (`p_out_sig` NULL assertion after ~70–100 s).
- **Stream and display.** Phase-I8 15.36 MSPS sender `cont wake budget=8
  wakecredit credits=4 idlenap`, daemon with `--ntsc --phase-i8 --pq sharp
  --deemph off --despiker off`, bit-exact fast blit, bounded 1.5/2.0 ms gap
  repair, and `mod_display_hook` + `mod_g2_video0` pushing NV12 VIDEO0 with a
  2048-byte stride under the stock UI. Audio/inactivity sounds muted; stock
  Pigeon and `dji_glasses` restored after the bench run.
- **Verified 2026-12-31 (LIVE):** 60 s and 90 s strict gates passed at
  ~59.9–60 fps with zero placement/corruption anomalies; a 600 s strict gate
  passed with 35,893 canvas frames, 59.92 fps field-ID rate, 59.93/s
  published, VIDEO0 59.825/s over 596.7 s, `gap_len_held=0`,
  `gap_unavailable=0`, `gap_stat.unverified=0`, `gap_stat.fuse=0`; Pigeon
  stayed up 779 s with no CP crash and the CP message pool free space matched
  baseline. Full-frame `age_us` (canvas ready to push) averaged ~8.5 ms (max
  19–27 ms). The offline latency model gives full-frame worst 32.85 ms and
  strips-8 worst 24.49 ms at the measured 9.992 ms panel; the live strips-8
  run overloaded the G2 under the observer and failed (overruns, 54 fields/s,
  `gap_len_held=4`/`unverified=8`), so it was reverted. Optical glass-to-glass
  below 25 ms remains unmeasured without a synchronized high-speed camera or
  photodiode.

## Remaining work for a Tinkerglass mod

The current `mods/analog` supports only G3/N3 (Sparrow2). G2 needs a separate
integration because the Pigeon CP image is loaded via host LK fastboot and
returns to stock on a CP reboot; the G2 data-only runtime has no USB mode and
its compatibility rules reject `/dev/mem`/`devmem` and `/vendor`/boot writes;
full-screen VIDEO0 applications are not yet validated in the G2 runtime. The
follow-up is to certify the G2 video-plane path in the mod SDK, agree a
supported host-assisted (or verified runtime) Pigeon bringup flow, port the
G2 daemon/channel/UI into preload/bins, and re-run the strict 60 fps gate,
long soak and optical latency measurement before declaring `zv900` in
`mod.json`.
