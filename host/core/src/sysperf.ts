// dji_services command channel on Goggles N3 firmware 01.00.1300 where dji_blackbox 19/31 is
// whitelisted. With root ADB, su may write filenames under /blackbox/system/sys_perf; the stock
// sys_perf_monitor runs them as dji_services. A short listener command starts a local nc shell
// there; the hook filenames are removed once it answers. Commands then run as dji_services, which
// may write /vendor and /cache (su may not), through one persistent TCP shell.
import type { ServiceChannel } from "./backend.ts";
import type { FirmwareInfo, SysPerfConfig } from "./contract.ts";
import { shq, sleep, type Device } from "./device.ts";
import type { Pipe } from "./link.ts";
import type { ServiceRunner } from "./vendorpush.ts";

/** Encode a shell command for a sys_perf hook filename: "/" cannot be in a filename. */
export function encodeSysPerfCommand(command: string): string {
  if (!command) throw new Error("sys_perf command must not be empty");
  if (/[\0\n\r\t]/.test(command)) throw new Error("sys_perf command contains control characters");
  return `x=\${PATH:0:1};${command.replaceAll("/", "${x}")}`;
}

/** The sys_perf_monitor hook filename for one index; it must fit the monitor's 255-byte tar command. */
export function sysPerfHookName(cfg: SysPerfConfig, index: string, command: string): string {
  const name = `${cfg.hook_prefix}${index};${encodeSysPerfCommand(command)}${cfg.hook_suffix}`;
  if (name.includes("/") || name.includes("\0") || name.includes(".tar.gz"))
    throw new Error(`invalid sys_perf hook name: ${name}`);
  const bytes = new TextEncoder().encode(name).length;
  if (bytes > cfg.max_filename_bytes)
    throw new Error(`sys_perf hook name is ${bytes} bytes, over the ${cfg.max_filename_bytes}-byte limit`);
  return name;
}

/** Every hook path to arm (all flight dirs and indices, as the monitor scans any active dir). */
export function sysPerfHookPaths(cfg: SysPerfConfig, command: string): string[] {
  const paths: string[] = [];
  for (const dir of cfg.hook_dirs)
    for (const index of cfg.hook_indices) paths.push(`${cfg.hook_dir}/${dir}/${sysPerfHookName(cfg, index, command)}`);
  return paths;
}

/** One shell line that checks the hook dirs and creates every hook file. No `exit`: Device.sh
 *  appends its RC marker after the command. */
export function sysPerfArmScript(cfg: SysPerfConfig, command: string): string {
  const dirs = cfg.hook_dirs.map((d) => shq(`${cfg.hook_dir}/${d}`));
  const paths = sysPerfHookPaths(cfg, command).map(shq);
  return `for d in ${dirs.join(" ")}; do test -d "$d" || { echo "missing $d" >&2; false; }; done && touch ${paths.join(" ")}`;
}

/** One shell line removing exactly this command's hook files. */
export function sysPerfCleanupScript(cfg: SysPerfConfig, command: string): string {
  return `rm -f ${sysPerfHookPaths(cfg, command).map(shq).join(" ")}`;
}

export function sysPerfListenerCommand(cfg: SysPerfConfig, port = cfg.port): string {
  return cfg.listener_command.replaceAll("{port}", String(port));
}

interface ShellSession {
  runRaw(cmd: string, timeoutMs?: number): Promise<{ out: string; code: number }>;
  run: ServiceRunner;
  close(): Promise<void>;
}

function shellSession(pipe: Pipe, defaultTimeoutMs = 60_000): ShellSession {
  const dec = new TextDecoder();
  let buf = "", nonce = 0;
  let tail: Promise<unknown> = Promise.resolve();
  let closed = false;

  async function runRaw(cmd: string, timeoutMs = defaultTimeoutMs): Promise<{ out: string; code: number }> {
    if (closed) throw new Error("the dji_services shell is closed");
    const id = ++nonce;
    const start = `__TG_SVC_${id}_`, end = `__TG_SVC_END_${id}__`;
    await pipe.send(new TextEncoder().encode(`${cmd}\nprintf '\\n${start}%d${end}\\n' $?\n`));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const at = buf.indexOf(start);
      if (at >= 0) {
        const stop = buf.indexOf(end, at + start.length);
        if (stop >= 0) {
          const code = Number.parseInt(buf.slice(at + start.length, stop), 10);
          const out = buf.slice(0, at).replace(/\n$/, "");
          buf = buf.slice(stop + end.length).replace(/^\r?\n/, "");
          return { out, code: Number.isNaN(code) ? -1 : code };
        }
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`the dji_services shell did not answer within ${Math.round(timeoutMs / 1000)} s`);
      let chunk: Uint8Array | null;
      try {
        chunk = await Promise.race([
          pipe.recv(),
          sleep(left).then(() => null),
        ]);
      } catch (e) {
        throw new Error(`the dji_services shell ended: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (chunk === null) throw new Error(`the dji_services shell did not answer within ${Math.round(timeoutMs / 1000)} s`);
      buf += dec.decode(chunk, { stream: true });
    }
  }

  // One command at a time: the listener is one shell, and a marker must not see another command's output.
  const run: ServiceRunner = (cmd) => {
    const p = tail.then(async () => { await runRaw(cmd); });
    tail = p.catch(() => undefined);
    return p;
  };

  return {
    runRaw,
    run,
    async close() {
      if (closed) return;
      closed = true;
      await pipe.close().catch(() => undefined);
    },
  };
}

export interface SysPerfOpenOpts {
  log?: (s: string) => void;
  /** how long the stock sys_perf_monitor may take to run the hooks (it is log-rotation paced) */
  timeoutMs?: number;
  pollMs?: number;
}

/** Open a dji_services command channel over the goggles' root ADB and the stock sys_perf monitor. */
export async function openSysPerfService(dev: Device, fw: FirmwareInfo, opts: SysPerfOpenOpts = {}): Promise<ServiceChannel> {
  const cfg = fw.sysPerf;
  if (fw.serviceChannel !== "sys_perf" || !cfg)
    throw new Error(`firmware ${fw.version ?? "unknown"} does not use the sys_perf dji_services channel`);
  if (!dev.connectTcp) throw new Error("this transport cannot reach a TCP listener on the goggles");
  const log = opts.log ?? (() => {});
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const listener = sysPerfListenerCommand(cfg);

  const root = await dev.sh("id");
  if (root.code !== 0 || !/\buid=0\b/.test(root.out))
    throw new Error(`the sys_perf dji_services channel needs root ADB (got: ${root.out.trim().slice(0, 120) || `exit ${root.code}`})`);

  log("starting the dji_services shell through the stock sys_perf monitor…");
  const arm = await dev.sh(sysPerfArmScript(cfg, listener));
  if (arm.code !== 0) {
    await dev.sh(sysPerfCleanupScript(cfg, listener)).catch(() => undefined);
    throw new Error(`could not arm the sys_perf hooks: ${arm.out.trim().slice(-300) || `exit ${arm.code}`}`);
  }

  let pipe: Pipe | null = null;
  let lastErr: unknown;
  try {
    const deadline = Date.now() + timeoutMs;
    while (!pipe && Date.now() < deadline) {
      try {
        pipe = await dev.connectTcp(cfg.port, Math.min(3000, Math.max(200, deadline - Date.now())));
      } catch (e) {
        lastErr = e;
        await sleep(Math.min(opts.pollMs ?? 1000, Math.max(0, deadline - Date.now())));
      }
    }
    if (!pipe) throw new Error(`the sys_perf shell did not start within ${Math.round(timeoutMs / 1000)} s (${lastErr instanceof Error ? lastErr.message : "no listener"})`);

    const clean = await dev.sh(sysPerfCleanupScript(cfg, listener));
    if (clean.code !== 0) throw new Error(`could not remove the sys_perf hooks: ${clean.out.trim().slice(-200) || `exit ${clean.code}`}`);

    const session = shellSession(pipe);
    const probe = await session.runRaw("id", 5000);
    if (!/\buid=0\b/.test(probe.out)) throw new Error(`the sys_perf listener is not root (${probe.out.trim().slice(0, 120)})`);
    const context = await session.runRaw("cat /proc/self/attr/current", 5000);
    if (!/dji_services/.test(context.out)) throw new Error(`the sys_perf listener is not in dji_services (${context.out.trim().slice(0, 120)})`);
    return {
      run: session.run,
      close: async () => {
        await pipe?.send(new TextEncoder().encode(`pkill -9 -f ${shq(`nc -ll -p ${cfg.port}`)}; exit\n`)).catch(() => undefined);
        await sleep(150);
        await session.close();
      },
    };
  } catch (e) {
    await dev.sh(sysPerfCleanupScript(cfg, listener)).catch(() => undefined);
    if (pipe) {
      await pipe.send(new TextEncoder().encode(`pkill -9 -f ${shq(`nc -ll -p ${cfg.port}`)}; exit\n`)).catch(() => undefined);
      await pipe.close().catch(() => undefined);
    }
    throw e;
  }
}
