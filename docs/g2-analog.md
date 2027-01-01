# Goggles 2 (`zv900`) analog receive path — status

The Goggles 2 Pigeon radio uses CEVA X1643/XC4500 DSPs, not the Sparrow2 radio
used by the Goggles 3/N3 analog mod. The OpenDJI patcher auto-detects both
Pigeon `cp.img` layouts (`wm169` 10.00.81.84 and `za530` 10.00.81.98/39158),
rejects mixed layouts, and was live-validated on the `10.00.81.98` (Android
39158) bench unit's own active `za530` container (`--cp-img` still selects the
wm169 container when needed). The complete receive-only host solution and full
bench record are in OpenDJI on branch `perf/g2-analog-60fps-stable`:
`docs/guides/g2-analog.md` and
`findings/sdr/g2-pigeon-analog-rx-and-display.md`
(`2026-12-31-live-dmi_10_tx-priority-fix-90-s-strict-gate-and-600-s-soak`,
`2027-01-01-live-strips-8-strict-gate-pass`, and
`2027-01-01-live-continuous-spin-sender-pigeon-service-stops-e3t-isolation-and-600-s-soak`).

## Implemented Tinkerglass G2 mod path (host-assisted, receive-only)

- **Tinkerglass runtime.** The G2 data-only runtime supports the two verified
  builds `10.00.81.84` (`01.12.0000`) and `10.00.81.98` (`01.15.0000`); both
  use the same 32-bit SELinux enforcing word `0x12c85b4` and the `/data`
  layout. The `analog` mod (branch `users/LAP87/g2-pigeon`) declares `zv900`
  and builds `analog_g2` + `analog_g2_daemon`; `channels` opens `analog_g2`,
  `aircraft_switch`/`quickbar` stay no-ops on G2, and `analog_g2` owns the
  direct VIDEO0 plane, spawns/retries `analog_g2_daemon` when Pigeon appears,
  and restores the display/cpufreq state on exit. The Tinkerglass core UI
  `/dev/ion` path uses the G2 `TG_LAYOUT_DATA` eagle-ion node.
- **Volatile Pigeon images.** OpenDJI's patcher builds plaintext volatile
  `normal.img`/`cp.img`/`info.img` from the unit's own stock firmware and
  loads them through host LK mode 0 without `modem-pub_key`; no permanent
  firmware/partition/`/system`/`/vendor` writes and `/cali` stays read-only.
  The CP image installs the read-only RTA7 IQ-ring hook, cacheable RXDFE ring
  descriptor, frozen X164 AGC updates, `DMI_10_TX` priority 24->30, wake-path
  `DMI_10_RX`/`HLC` priority 21 (guarded), and redirects CP `Sys_monitor`'s
  high-rate `0x100`/`0x103` monitor messages to its cleanup/free path while
  keeping all other handlers. That last patch is required for long stable
  runs: the monitor handlers otherwise preempt the hook in 20-150 s bursts
  and occasionally drop 1.5 ms RXDFE halves. A CP reboot returns to stock.
- **Host companion.** `tools/g2_host.py start` in the analog mod repo (with an
  OpenDJI checkout) pulls stock images read-only if `--vendor-dir` is omitted,
  writes `freq_mhz`/`standard` to
  `/data/tinkerglass/data/analog/analog.conf`, and calls OpenDJI
  `sdr/g2_analog_start.sh --pigeon-only`, which loads the volatile images and
  starts the Pigeon phase-I8 sender without touching the Tinkerglass display
  runtime. `stop` stops the sender and restores 100% stock Pigeon via
  `pigeon_bringup.py --restore`; live validation on the bench G2 confirmed
  that `stop` returns stock Pigeon while leaving the Tinkerglass runtime
  untouched, and that `start --pigeon-only` reloads the volatile images and
  restarts the sender with the display app already open. `status` prints
  mod/Pigeon state. Pass `--ogs-path`/`--key-hex` or set `PIGEON_TBIE_KEY` for
  OpenDJI's patcher. The Pigeon sender stays in OpenDJI host tooling because
  its `/dev/usb-ffs` path is rejected inside G2 mod artifacts.
- **Continuous spin stream.** The tested sender is
  `cont wake budget=8 wakecredit credits=8 nice=-10 wnice=-15` (no `idlenap`;
  Pigeon `nanosleep` granularity is ~10 ms). Credit return uses the hook wake
  entry counter (`mb[28]`) plus parsed ACK bytes across split reads, so a
  dropped ACK cannot strand a credit slot; a bounded one-credit-per-second
  reclaim is the fallback if a wake message is lost. The sender quiesces
  250 ms at startup before resetting counters. `console_hb` and the DJI
  background services (`dji_sys`, `dji_monitor`, `dji_wlm_slave`, `dji_sec`,
  `dji_amt`, `sdrs_log`) are stopped at sender start via volatile
  `setprop ctl.stop` because they preempt the single-core spin sender after
  ~100 s uptime; stock restore/rebringup resets them.
- **Daemon/display scheduling.** `analog_g2` runs on CPU3 SCHED_FIFO 50
  (nice -10 fallback) and logs through a lock-free 512-slot ring drained by a
  low-priority logger thread (`g2v_log_thread`, nice 19); daemon USB reaper
  CPU0 SCHED_FIFO 40, demod CPU2 nice -20 SCHED_FIFO 60, pixel worker CPU1
  nice -15 SCHED_FIFO 55. `g2_canvas_mon` captures run on CPU3 SCHED_FIFO 45
  (nice -20 fallback), below the display worker and above background tasks,
  preventing false `strip_incomplete` fields from CPU0 starvation. Daemon
  uses phase-I8 (`--strips 8`), a 32-deep URB ring and a 2 MiB phase ring. The
  in-place strip writer updates changed bands with a scanline-window deferral
  based on the V-sync callback. E3T stays at 1.2 GHz and
  `sched_rt_runtime_us=950000` unchanged.

## Verified results (LIVE)

- **2026-12-31 full-frame:** 60 s and 90 s strict gates passed at ~59.9-60 fps
  with zero placement/corruption anomalies; a 600 s strict gate passed with
  35,893 canvas frames, 59.92 fps field-ID rate, 59.93/s published, VIDEO0
  59.825/s over 596.7 s, `gap_len_held=0`, `gap_unavailable=0`,
  `gap_stat.unverified=0`, `gap_stat.fuse=0`; Pigeon stayed up 779 s with no
  CP crash and CP message-pool free space unchanged.
- **2027-01-01 strips-8/in-place, both containers:** wm169 60 s gate
  (`strip_strict60_consolehb2.json`): canvas 59.93 fps, published 59.951/s,
  VIDEO0 strips 59.944 fields/s over 60,974 ms, zero anomalies/displacement,
  `strip_missing=0`, `strip_incomplete=0`, `gap_stat.unverified=0`,
  `fuse=0`, sender `ovr_sum=0`, `bk_max=39`; active za530
  (`strip_strict60_za530_3.json`): canvas 59.94 fps, VIDEO0 strips 59.939
  fields/s over 60,745 ms, zero anomalies/displacement, sender `ovr_sum=0`,
  `bk_max=38`, `ring_ms_max=12.6 ms`.
- **2027-01-01 final clean Tinkerglass analog app/daemon (continuous spin
  credits=8, service stops, CPU isolation, Sys_monitor fix, async logger,
  monitor fix):** 60 s strict gate PASS: canvas 59.94 fps (3597 frames,
  `fid_span=3596`, `gaps100=0`), published 59.945/s, VIDEO0 strips 59.946
  fields/s over 61,722 ms, `anomalies=0`, `disp_frames=0`, `disp_rows_max=0`,
  `corrupt_frames=0`, `disp_valid_min=15`, `strip_missing=0`,
  `strip_incomplete=0`, `strip_retries=0`, `strip_repairs=0`,
  `gap_len_held=0`, `gap_unavailable=0`, `gap_stat` all zeros, sender
  `halves=1667`/window, `ovr_sum=0`, `zw_sum=0`, `wp=8`, `wrs=0`,
  `gap_ms=0`, `wake_err=0`. The clean volatile za530 CP image has SHA-256
  `3d814057...` (6,318,496 B; clean hook 3746 B, SHA-256 `fa67f44c...`).
- **2027-01-01 final clean 1200 s strict gate/soak PASS:** canvas 59.94 fps
  (71,935 frames, `fid_span=71,934`, `gaps100=0`), published 59.946/s, VIDEO0
  strips 59.947 fields/s over 1,200,664 ms, `anomalies=0`, `disp_frames=0`,
  `disp_rows_max=0`, `corrupt_frames=0`, `disp_valid_min=15`,
  `disp_reprime=0`, `strip_missing=0`, `strip_incomplete=0`,
  `strip_retries=0`, `strip_repairs=0`, `gap_len_held=0`,
  `gap_unavailable=0`, `gap_stat` `0,0,0,0,0,0,1,0,0,0` unchanged (early=1;
  unverified/fuse `0->0`); sender 484 windows avg 15,362 kB/s, `ovr_sum=0`,
  `dup_last=0`, `bk_max=20`, `zw_sum=0`, `gap_ms_sum=0`, `wake_err_last=0`,
  final window `halves=1667`, `wp=8`, `wrs=0`; status sampler ring
  3.0/23.1/3.27 ms min/max/avg (1197 samples), no field loss, no CP reset.
- **2027-01-01 earlier 600 s strict gate/soak PASS (pre-final build):**
  canvas 59.94 fps (35,968 frames, `fid_span=35,967`, `gaps100=0`), published
  59.95/s, VIDEO0 strips 59.947 fields/s over 601,753 ms, `anomalies=0`,
  `disp_frames=0`, `strip_missing=0`, `strip_incomplete=0`,
  `strip_repairs=0`, `gap_len_held=1->1`, `gap_unavailable=0`, sender
  `ovr_sum=0`, `bk_max=16`, `zw_sum=0`, `gap_ms=0`, `wake_err=0`; image
  SHA-256 `f9798bd4...`.
- **Latency boundary.** The offline strips-8 model gives mean 15.09 / p95
  21.83 / worst 24.49 ms at the measured 9.992 ms panel and is not optical
  proof; optical glass-to-glass below 25 ms and visible panel tearing remain
  unmeasured without a synchronized high-speed camera/photodiode. Tuning a
  new channel still requires a host companion bringup/reload because the
  volatile Pigeon image fixes the frequency.

## Why a host step remains

- The Pigeon CP hook/AGC/priority/Sys_monitor patches live in a volatile image
  loaded by host LK fastboot; a CP reboot returns to stock. There is no
  validated runtime upload path from inside G2, and mod compatibility rules
  correctly forbid writing `/vendor`/boot/partition data.
- The Pigeon sender targets `/dev/usb-ffs`, which G2 compatibility rules
  reject in built mod artifacts; it stays in OpenDJI's host tooling.
- The G2 mod uses direct `libduml`/VIDEO0 calls rather than `core.display`;
  broader validation across weaker signals, recordings and other units is
  still pending before declaring G2 support stable.
