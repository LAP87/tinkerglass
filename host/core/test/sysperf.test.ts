// The N3 01.00.1300 dji_services channel over root ADB and the stock sys_perf monitor.
import assert from "node:assert/strict";
import { test } from "node:test";
import { firmwareInfo } from "../src/contract.ts";
import type { Device, ShellResult } from "../src/device.ts";
import type { Pipe } from "../src/link.ts";
import {
  encodeSysPerfCommand, openSysPerfService, sysPerfArmScript, sysPerfCleanupScript,
  sysPerfHookName, sysPerfHookPaths, sysPerfListenerCommand,
} from "../src/sysperf.ts";

const N3_1300 = firmwareInfo("01.00.1300", "zv300");
const N3_0900 = firmwareInfo("01.00.0900", "zv300");

test("N3 firmware selects the service channel and carries the sys_perf/DCS contract", () => {
  assert.equal(N3_0900.serviceChannel, "blackbox");
  assert.equal(N3_1300.serviceChannel, "sys_perf");
  assert.equal(firmwareInfo("01.00.1600", "zv902").serviceChannel, null);
  assert.equal(N3_1300.sysPerf?.hook_dir, "/blackbox/system/sys_perf");
  assert.equal(N3_1300.sysPerf?.max_filename_bytes, 85);
  assert.equal(N3_1300.sysPerf?.port, 4444);
  assert.equal(N3_1300.dcs?.export_dir, "/data/export/exported");
  assert.equal(N3_1300.dcs?.adb_script, "/data/dji/tg-adb-dcs.sh");
  assert.equal(sysPerfListenerCommand(N3_1300.sysPerf!), "busybox nc -ll -p 4444 -e /system/bin/sh &");
});

test("sys_perf hook names encode / and fit the monitor's filename limit", () => {
  const cfg = N3_1300.sysPerf!;
  const cmd = "sh /data/dji/tg-adb-dcs.sh";
  assert.equal(encodeSysPerfCommand(cmd), "x=${PATH:0:1};sh ${x}data${x}dji${x}tg-adb-dcs.sh");
  assert.throws(() => encodeSysPerfCommand("a\nb"), /control/);
  assert.throws(() => encodeSysPerfCommand(""), /empty/);
  const name = sysPerfHookName(cfg, "1", cmd);
  assert.equal(name, "ktop.log.1;x=${PATH:0:1};sh ${x}data${x}dji${x}tg-adb-dcs.sh #.9999");
  assert.ok(new TextEncoder().encode(name).length <= cfg.max_filename_bytes);
  const paths = sysPerfHookPaths(cfg, cmd);
  assert.equal(paths.length, 16);
  assert.ok(paths.every((p) => p.startsWith("/blackbox/system/sys_perf/")));
  assert.equal(new Set(paths).size, 16);
  assert.equal(paths[0], `/blackbox/system/sys_perf/0/${name}`);

  const arm = sysPerfArmScript(cfg, cmd);
  assert.match(arm, /for d in '\/blackbox\/system\/sys_perf\/0'/);
  assert.match(arm, /test -d "\$d"/);
  assert.match(arm, /touch '\/blackbox\/system\/sys_perf\/0\/ktop\.log\.1;/);
  assert.match(arm, /&& touch /);
  assert.doesNotMatch(arm, /\bexit\b/);
  const clean = sysPerfCleanupScript(cfg, cmd);
  assert.match(clean, /^rm -f '/);
  assert.equal(clean.split("'").length - 1 >= 32, true);

  assert.throws(() => sysPerfHookName({ ...cfg, max_filename_bytes: 10 }, "1", "true"), /over the 10-byte limit/);
});

function fakeServiceDevice(opts: { root?: boolean; context?: string; failArm?: boolean; failConnectOnce?: boolean } = {}) {
  const commands: string[] = [];
  let armed = false, cleaned = 0, connectCalls = 0;
  const chunks: Uint8Array[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  let input = "";
  let pending = "";
  const sendChunk = (s: string) => { chunks.push(new TextEncoder().encode(s)); wake?.(); };
  const feed = (line: string) => {
    const m = /^printf '\\n(__TG_SVC_\d+_)%d(__TG_SVC_END_\d+__)\\n' \$\?$/.exec(line);
    if (m) {
      const out = pending === "id" ? "uid=0(root) gid=0(root) groups=0(root)\n"
        : pending === "cat /proc/self/attr/current" ? `${opts.context ?? "u:r:dji_services:s0"}\n` : "";
      sendChunk(`${out}\n${m[1]}0${m[2]}\n`);
      pending = "";
      return;
    }
    if (line.trim()) pending = line.trim();
  };
  const pipe: Pipe = {
    async send(data) {
      if (closed) throw new Error("closed");
      input += new TextDecoder().decode(data);
      for (;;) {
        const i = input.indexOf("\n");
        if (i < 0) break;
        const line = input.slice(0, i);
        input = input.slice(i + 1);
        feed(line);
      }
    },
    async recv() {
      while (!chunks.length) {
        if (closed) throw new Error("closed");
        await new Promise<void>((ok) => { wake = ok; });
        wake = null;
      }
      return chunks.shift()!;
    },
    async close() { closed = true; wake?.(); },
  };
  const dev: Device & { commands: string[]; get armed(): boolean; get cleaned(): number } = {
    label: "fake-root-adb",
    commands,
    get armed() { return armed; },
    get cleaned() { return cleaned; },
    async sh(cmd: string): Promise<ShellResult> {
      commands.push(cmd);
      if (cmd === "id") return { out: opts.root === false ? "uid=2000(u0_a2000) gid=2000\n" : "uid=0(root) gid=0(root)\n", code: 0 };
      if (cmd.startsWith("for d in ")) {
        if (opts.failArm) return { out: "missing /blackbox/system/sys_perf\n", code: 1 };
        armed = true;
        return { out: "", code: 0 };
      }
      if (cmd.startsWith("rm -f ")) { cleaned++; armed = false; return { out: "", code: 0 }; }
      return { out: "", code: 0 };
    },
    async push() { throw new Error("unexpected push"); },
    async pull() { throw new Error("unexpected pull"); },
    async connectTcp(port: number, _timeoutMs: number) {
      assert.equal(port, 4444);
      connectCalls++;
      if (opts.failConnectOnce && connectCalls === 1) throw new Error("not listening yet");
      return pipe;
    },
  };
  return { dev, commands, pipe };
}

test("openSysPerfService arms hooks, probes dji_services, runs commands and cleans up", async () => {
  const { dev, commands } = fakeServiceDevice({ failConnectOnce: true });
  const logs: string[] = [];
  const ch = await openSysPerfService(dev, N3_1300, { log: (s) => logs.push(s), pollMs: 1, timeoutMs: 500 });
  assert.ok(commands.some((c) => c.startsWith("for d in ") && c.includes("touch ")));
  assert.ok(commands.some((c) => c.startsWith("rm -f ")));
  assert.ok(logs.some((l) => l.includes("sys_perf")));
  await ch.run("touch /vendor/tg_test");
  await ch.run("rm -f /vendor/tg_test");
  await ch.close();
  assert.equal(dev.cleaned, 1);
  assert.equal(dev.armed, false);
});

test("openSysPerfService refuses non-root ADB, non-dji_services and a missing listener", async () => {
  const nonRoot = fakeServiceDevice({ root: false });
  await assert.rejects(openSysPerfService(nonRoot.dev, N3_1300, { timeoutMs: 20 }), /needs root ADB/);
  assert.equal(nonRoot.dev.armed, false);

  const wrongContext = fakeServiceDevice({ context: "u:r:su:s0" });
  await assert.rejects(openSysPerfService(wrongContext.dev, N3_1300, { pollMs: 1, timeoutMs: 100 }), /not in dji_services/);
  assert.equal(wrongContext.dev.armed, false);
  assert.equal(wrongContext.dev.cleaned >= 1, true);

  const failArm = fakeServiceDevice({ failArm: true });
  await assert.rejects(openSysPerfService(failArm.dev, N3_1300, { timeoutMs: 20 }), /could not arm/);

  const noListener = fakeServiceDevice();
  noListener.dev.connectTcp = async () => { throw new Error("not listening"); };
  await assert.rejects(openSysPerfService(noListener.dev, N3_1300, { pollMs: 1, timeoutMs: 20 }), /did not start/);
  assert.equal(noListener.dev.cleaned >= 1, true);

  const noTcp = fakeServiceDevice();
  delete noTcp.dev.connectTcp;
  await assert.rejects(openSysPerfService(noTcp.dev, N3_1300, { timeoutMs: 20 }), /cannot reach a TCP listener/);
});

test("openSysPerfService refuses a firmware that does not use sys_perf", async () => {
  const { dev } = fakeServiceDevice();
  await assert.rejects(openSysPerfService(dev, N3_0900, { timeoutMs: 20 }), /does not use the sys_perf/);
});
