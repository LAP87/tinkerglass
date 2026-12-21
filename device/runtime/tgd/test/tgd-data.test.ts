// Host tests for tgd's Goggles 2 data-only layout (TG_LAYOUT=data): versions under
// /data/tinkerglass, no /vendor, the G2 boot payload and SELinux switch, sessions pinned to
// TG_CURRENT_DIR and uninstall keeping the shared data tree.
import assert from "node:assert/strict";
import { closeSync, existsSync, mkdirSync, openSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAKE_LINK, fakeMem } from "./hostbuild.ts";
import {
  CACHE, makeRoot, type Root, stage, tgd, read, ctl, triggerFiles, triggerPresent,
  remounts, session, exited, until, memWord, describe, test,
} from "./tgd.fixture.ts";

const G2_BUILD = "10.00.81.84";
const G2_ADDR = 0x12c85b4;   // contract/firmware.json g2.selinux.builds[G2_BUILD].address

function g2Root(): Root {
  const r = makeRoot();
  r.env.TG_LAYOUT = "data";
  writeFileSync(join(r.dir, "props/ro.dji.build.version"), G2_BUILD);
  fakeMem(r.dir, { [G2_ADDR]: 1 });
  return r;
}

const currentLink = (r: Root) => readlinkSync(join(r.dir, "data/tinkerglass/current"));
const dataPath = (r: Root, p: string) => join(r.dir, "data/tinkerglass", p);
const modeOf = (r: Root, p: string) => statSync(dataPath(r, p)).mode & 0o777;

describe("data layout", () => {
  test("commit installs under the data root, keeps modes and never touches /vendor", () => {
    const r = g2Root();
    const res = tgd(r, "commit", stage(r));
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.boot_start, true);
    assert.equal(res.ram, false);
    const cur = currentLink(r);
    assert.match(cur, /^v0\.1\.0-[0-9a-f]{8}$/);
    assert.equal(read(r, `data/tinkerglass/${cur}/mods/demo/demo.so`), "demo 1");
    assert.equal(modeOf(r, `${cur}/bin/tgd`), 0o755);
    assert.equal(modeOf(r, `${cur}/lib/loader.so`), 0o644);
    assert.equal(modeOf(r, cur), 0o755, "version dirs stay 0755");
    assert.ok(!existsSync(join(r.dir, "vendor/tinkerglass")), "no /vendor tree");
    assert.equal(remounts(r), "", "no remounts");
    assert.ok(!existsSync(dataPath(r, "boot.rc")), "no published boot rc");
    const s = tgd(r, "status");
    assert.equal(s.installed, true);
    assert.equal(s.dir, cur);
    assert.equal(s.boot_start_installed, true);
    assert.equal(s.vendor_ro, null);
    assert.deepEqual(s.usb, { enabled: false, active: false, restart: false });
    assert.equal(read(r, "data/tinkerglass/config/demo.conf"), "");
    for (const d of ["config", "data/demo", "state", "log", "run/display"])
      assert.ok(existsSync(dataPath(r, d)), d);
  });

  test("--ram is refused and leave-ram is a false no-op", () => {
    const r = g2Root();
    const res = tgd(r, "commit", stage(r), "--ram");
    assert.equal(res.ok, false);
    assert.match(String(res.error), /RAM.*data layout/i);
    assert.ok(!existsSync(dataPath(r, "current")));
    assert.ok(!existsSync(join(r.dir, "vendor/tinkerglass")));
    const leave = tgd(r, "leave-ram");
    assert.deepEqual(leave, { ok: true, ram: false });
    assert.equal(tgd(r, "status").ram, false);
  });

  test("rollback and finalize keep config/data/state/log; uninstall prunes versions only", () => {
    const r = g2Root();
    assert.equal(tgd(r, "commit", stage(r, { version: "0.1.0" })).ok, true);
    const v1 = currentLink(r);
    const b = tgd(r, "commit", stage(r, { version: "0.2.0" }));
    assert.equal(b.previous, v1);
    const v2 = currentLink(r);
    assert.deepEqual(tgd(r, "status").other_versions, [v1]);
    writeFileSync(dataPath(r, "config/keep"), "c\n");
    writeFileSync(dataPath(r, "data/keep"), "d\n");
    writeFileSync(dataPath(r, "state/keep"), "s\n");
    writeFileSync(dataPath(r, "log/keep"), "l\n");
    assert.equal(tgd(r, "rollback").ok, true);
    assert.equal(currentLink(r), v1);
    assert.ok(!existsSync(dataPath(r, v2)), "the replaced version is pruned");
    assert.equal(read(r, "data/tinkerglass/config/keep"), "c\n");
    assert.equal(read(r, "data/tinkerglass/data/keep"), "d\n");
    assert.equal(read(r, "data/tinkerglass/state/keep"), "s\n");
    assert.equal(read(r, "data/tinkerglass/log/keep"), "l\n");
    assert.equal(tgd(r, "commit", stage(r, { version: "0.3.0" })).ok, true);
    assert.equal(tgd(r, "finalize").ok, true);
    assert.equal(read(r, "data/tinkerglass/config/keep"), "c\n");
    assert.equal(read(r, "data/tinkerglass/data/keep"), "d\n");

    assert.equal(tgd(r, "commit", stage(r, { version: "0.3.0", rc: false })).ok, true);
    assert.equal(tgd(r, "arm").ok, true, "arm works without a boot rc");
    assert.equal(triggerPresent(r), true);
    assert.equal(tgd(r, "uninstall").ok, true);
    assert.ok(!existsSync(dataPath(r, "current")));
    assert.ok(!existsSync(dataPath(r, "stage")));
    assert.equal(read(r, "data/tinkerglass/config/keep"), "c\n");
    assert.equal(read(r, "data/tinkerglass/data/keep"), "d\n");
    assert.equal(read(r, "data/tinkerglass/state/keep"), "s\n");
    assert.equal(read(r, "data/tinkerglass/log/keep"), "l\n");
    assert.ok(existsSync(dataPath(r, "")), "data root kept while config/data stay");
    assert.deepEqual(triggerFiles(r), { tag: "", block: "" });
    const armAfter = tgd(r, "arm");
    assert.equal(armAfter.ok, false, "cannot arm without an installed current version");
    assert.match(String(armAfter.error), /not installed/);
    assert.deepEqual(triggerFiles(r), { tag: "", block: "" });
    assert.equal(tgd(r, "uninstall", "--purge").ok, true);
    assert.ok(!existsSync(dataPath(r, "")));
  });

  test("uninstall --purge keeps a busy version and removes the rest of the data tree", () => {
    const r = g2Root();
    assert.equal(tgd(r, "commit", stage(r, { rc: false })).ok, true);
    const v = currentLink(r);
    writeFileSync(dataPath(r, "config/keep"), "c\n");
    writeFileSync(dataPath(r, "data/keep"), "d\n");
    writeFileSync(dataPath(r, "state/keep"), "s\n");
    writeFileSync(dataPath(r, "log/keep"), "l\n");
    const fd = openSync(dataPath(r, `${v}/index`), "r");
    try {
      const res = tgd(r, "uninstall", "--purge");
      assert.equal(res.ok, true);
      assert.equal(res.left, 1);
      assert.ok(existsSync(dataPath(r, v)), "busy version stays");
      for (const gone of ["config", "data", "state", "log"])
        assert.ok(!existsSync(dataPath(r, gone)), `${gone} purged`);
    } finally { closeSync(fd); }
    assert.equal(tgd(r, "uninstall", "--purge").left, 0);
    assert.ok(!existsSync(dataPath(r, "")), "idle purge removes the shared root");
  });

  test("usb is off in the data layout and switch commands fail without touching boot.rc", () => {
    const r = g2Root();
    assert.equal(tgd(r, "commit", stage(r)).ok, true);
    const usb = tgd(r, "usb");
    assert.deepEqual([usb.ok, usb.enabled, usb.active, usb.restart], [true, false, false, false]);
    const sw = tgd(r, "usb", "switch");
    assert.equal(sw.ok, false);
    assert.match(String(sw.error), /data layout/);
    assert.equal(tgd(r, "usb", "off").ok, false);
    assert.ok(!existsSync(join(r.dir, "vendor/tinkerglass")));
    assert.ok(!existsSync(join(r.dir, "props/ctl.loadrc")));
  });

  test("the G2 boot trigger payload is dynamic, build-gated and ends with the marker", () => {
    const r = g2Root();
    assert.equal(tgd(r, "commit", stage(r, { rc: false })).ok, true);
    assert.equal(tgd(r, "arm").ok, true);
    const { tag, block } = triggerFiles(r);
    assert.ok(Buffer.byteLength(block) < 4096);
    assert.ok(!block.includes("\n"));
    assert.match(block, /^\( : > \/cache\/mute_sound \) 2>\/dev\/null; B=\$\(\/system\/bin\/getprop ro\.dji\.build\.version\)/);
    assert.match(block, /\{ \/system\/bin\/setprop dji\.audio_service 0; \( : > \/tmp\/boot_music_play_done \) 2>\/dev\/null; \( : > \/cache\/mute_sound \) 2>\/dev\/null; TG_LAYOUT=data/);
    assert.match(block, /\/system\/bin\/getprop ro\.dji\.build\.version/);
    assert.match(block, /10\.00\.81\.84/);
    assert.ok(block.includes("10.00.81.84\\|*"), "accepts build|*");
    assert.match(block, /\/sbin\/busybox devmem 0x12c85b4 32/);
    assert.match(block, /TG_LAYOUT=data TG_CURRENT_DIR=\/data\/tinkerglass\/current \/data\/tinkerglass\/current\/bin\/tgd boot/);
    assert.ok(block.includes("} || { TG_LAYOUT=data TG_CURRENT_DIR=/data/tinkerglass/current /data/tinkerglass/current/bin/tgd boot; }; elif"));
    assert.ok(block.includes("else { TG_LAYOUT=data TG_CURRENT_DIR=/data/tinkerglass/current /data/tinkerglass/current/bin/tgd boot; }; fi"));
    assert.match(block, /: upgrade_test$/);
    assert.doesNotMatch(block, /ctl\.loadrc|\/vendor\//);
    assert.match(tag, new RegExp(`upgrade_tag:client_saved_cmd_size\\nvalue:0x${Buffer.byteLength(block).toString(16)}\\n`));
    assert.equal(triggerPresent(r), true);
    assert.equal(tgd(r, "disarm").ok, true);
    assert.deepEqual(triggerFiles(r), { tag: "", block: "" });

    // A foreign saved command is never overwritten or removed.
    const foreign = {
      tag: "upgrade_tag:client_saved_cmd_size\nvalue:0x1e\n",
      block: "upgrade_test -t loop --count 3\n",
    };
    mkdirSync(join(r.dir, CACHE), { recursive: true });
    writeFileSync(join(r.dir, CACHE, "upgrade_info"), foreign.tag);
    writeFileSync(join(r.dir, CACHE, "UP_INFO_BLK_UP_TEST_SAVED_CMD"), foreign.block);
    const arm = tgd(r, "arm");
    assert.equal(arm.ok, false);
    assert.match(String(arm.error), /saved command pending/);
    assert.deepEqual(triggerFiles(r), foreign);
    assert.equal(tgd(r, "disarm").ok, true);
    assert.deepEqual(triggerFiles(r), foreign);

    // An older payload of ours (marker + data paths/tgd) is replaced.
    const old = "TG_LAYOUT=data TG_CURRENT_DIR=/data/tinkerglass/current /data/tinkerglass/current/bin/tgd boot; : upgrade_test";
    writeFileSync(join(r.dir, CACHE, "upgrade_info"), `upgrade_tag:client_saved_cmd_size\nvalue:0x${old.length.toString(16)}\n`);
    writeFileSync(join(r.dir, CACHE, "UP_INFO_BLK_UP_TEST_SAVED_CMD"), old);
    assert.equal(tgd(r, "arm").ok, true);
    assert.notEqual(triggerFiles(r).block, old);
    assert.equal(triggerPresent(r), true);
  });

  test("session pins TG_CURRENT_DIR to the resolved version and uses dji.glasses_service", async () => {
    const r = g2Root();
    assert.equal(tgd(r, "commit", stage(r, { rc: false })).ok, true);
    const real = realpathSync(dataPath(r, "current"));
    const c = session(r, "start");
    try {
      await until(() => read(r, "ui.log").includes("start"));
      const line = read(r, "ui.log").split("\n").find((l) => l.startsWith("start"))!;
      assert.ok(line.includes(`current=${real}`), line);
      assert.ok(line.includes(`preload=${real}/lib/loader.so`), line);
      assert.ok(ctl(r).includes("dji.glasses_service 0"), ctl(r));
      assert.equal(read(r, "props/dji.glasses_service").trim(), "0");
      assert.doesNotMatch(ctl(r), /ctl\.(start|stop)/);
      const runcon = read(r, "runcon.log").trim().split("\n").pop() ?? "";
      assert.ok(runcon.includes("u:r:dji_glasses:s0 "), runcon);
      assert.ok(runcon.includes(`${r.dir}/system/bin/dji_glasses -g -f`), runcon);
    } finally {
      assert.equal(tgd(r, "stop").ok, true);
      await exited(c);
    }
    assert.ok(ctl(r).includes("dji.glasses_service 1"), ctl(r));
  });

  test("the data layout does not start core.link (no USB mode)", async () => {
    const r = g2Root();
    assert.equal(tgd(r, "commit", stage(r, { rc: false, link: FAKE_LINK })).ok, true);
    const c = session(r, "start");
    try {
      await until(() => read(r, "ui.log").includes("start"));
      await until(() => read(r, "data/tinkerglass/log/tinkerglass.log").includes("link not started"));
    } finally {
      assert.equal(tgd(r, "stop").ok, true);
      await exited(c);
    }
    assert.equal(read(r, "link.log"), "", "no link process was started");
    const log = read(r, "data/tinkerglass/log/tinkerglass.log");
    assert.match(log, /link not started: the USB mode is not available in the data layout \(Goggles 2\)/);
    assert.doesNotMatch(log, /link started/);
  });

  test("boot switches the G2 SELinux word from enforce to permissive and starts without a boot rc", async () => {
    const r = g2Root();
    // A build suffix is accepted by the build gate.
    writeFileSync(join(r.dir, "props/ro.dji.build.version"), `${G2_BUILD}|suffix`);
    assert.equal(tgd(r, "commit", stage(r, { rc: false })).ok, true);
    assert.equal(tgd(r, "arm").ok, true);
    fakeMem(r.dir, { [G2_ADDR]: 1 });
    const c = session(r, "boot");
    try {
      await until(() => read(r, "ui.log").includes("start"));
    } finally {
      assert.equal(tgd(r, "stop").ok, true);
      await exited(c);
    }
    assert.equal(memWord(r, G2_ADDR), 0, "enforce word written to permissive");
    const log = read(r, "data/tinkerglass/log/tinkerglass.log");
    assert.match(log, /SELinux permissive \(Goggles 2 selinux_enforcing at 0x12c85b4\)/);
    assert.ok(log.indexOf("SELinux permissive") < log.indexOf("starting dji_glasses"));
    assert.ok(read(r, "ui.log").includes(`current=${realpathSync(dataPath(r, "current"))}`));
  });

  test("boot accepts an already-permissive G2 kernel", async () => {
    const r = g2Root();
    assert.equal(tgd(r, "commit", stage(r, { rc: false })).ok, true);
    assert.equal(tgd(r, "arm").ok, true);
    fakeMem(r.dir, { [G2_ADDR]: 0 });
    const c = session(r, "boot");
    try {
      await until(() => read(r, "ui.log").includes("start"));
    } finally {
      assert.equal(tgd(r, "stop").ok, true);
      await exited(c);
    }
    assert.equal(memWord(r, G2_ADDR), 0);
    assert.match(read(r, "data/tinkerglass/log/tinkerglass.log"), /SELinux already permissive/);
  });

  test("boot works without the G3 bootmode node, as on Goggles 2", async () => {
    const r = g2Root();
    rmSync(join(r.dir, "sys/devices/platform/soc/soc:bootmode/bootmode"), { force: true });
    assert.equal(tgd(r, "commit", stage(r, { rc: false })).ok, true);
    assert.equal(tgd(r, "arm").ok, true);
    const c = session(r, "boot");
    try {
      await until(() => read(r, "ui.log").includes("start"));
    } finally {
      assert.equal(tgd(r, "stop").ok, true);
      await exited(c);
    }
    assert.doesNotMatch(read(r, "data/tinkerglass/state/last_boot"), /skipped/);
    assert.match(read(r, "data/tinkerglass/state/last_boot"), /ok/);
  });

  for (const [what, word, build, re] of [
    ["another SELinux word", 2, G2_BUILD, /not the contract value; left alone/],
    ["an unknown G2 build", 1, "10.00.67.17", /has no SELinux switch; left alone/],
  ] as const) {
    test(`boot leaves ${what} alone and falls back to stock`, async () => {
      const r = g2Root();
      writeFileSync(join(r.dir, "props/ro.dji.build.version"), build);
      assert.equal(tgd(r, "commit", stage(r, { rc: false })).ok, true);
      assert.equal(tgd(r, "arm").ok, true);
      fakeMem(r.dir, { [G2_ADDR]: word });
      assert.equal(await exited(session(r, "boot")), 0);
      assert.equal(memWord(r, G2_ADDR), word, "nothing written");
      assert.equal(read(r, "ui.log"), "", "no modded UI");
      assert.doesNotMatch(ctl(r), /dji\.glasses_service/);
      assert.equal(read(r, "data/tinkerglass/state/attempts").trim(), "1");
      assert.match(read(r, "data/tinkerglass/state/last_boot"), /skipped: SELinux switch failed/);
      assert.equal(triggerPresent(r), true, "the next boot tries again");
      assert.match(read(r, "data/tinkerglass/log/tinkerglass.log"), re);
      assert.match(read(r, "data/tinkerglass/log/tinkerglass.log"), /boot: SELinux switch failed, stock UI/);
    });
  }
});
