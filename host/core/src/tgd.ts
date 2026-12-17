// Client for the on-device tgd binary (all commands print one JSON object).
import { TGD, device } from "./contract.ts";
import { shq, type Device } from "./device.ts";

export interface TgdStatus {
  ok: true;
  tgd: string;
  installed: boolean;
  version?: string;
  dir?: string;
  index_error?: string;
  mods?: { id: string; version: string; kind: "core" | "mod" }[];
  other_versions: string[];
  boot_start_installed: boolean;
  /** the /cache trigger is planted for the next boot; null: the ADB shell may not read /cache
   * under enforcing */
  boot_trigger: boolean | null;
  armed: boolean;
  disabled: boolean;
  attempts: number;
  attempts_max: number;
  build: { current: string; installed: string | null };
  last_boot: string | null;
  last_crash: string | null;
  session: { running: boolean; info: string | null; health: string | null };
  stock_ui: string;
  vendor_ro: boolean | null;
  /** RAM try mounted over the vendor root */
  ram: boolean;
  /** first problem in the directory tree (read-only check), null when fine */
  tree: string | null;
  /** tinkerglass USB mode (own control 0, control 1 and video interfaces; ADB without DUML):
   * enabled = the setting, applied at boot start; active = the goggles are in it now;
   * restart = init still has a boot.rc from before this USB layout (an update without a
   * restart): no switch until the goggles restart. Absent from older tgd versions. */
  usb?: { enabled: boolean; active: boolean; restart?: boolean };
  /** the goggles' own battery, from the pack's MCU report (the log line dji_sys keeps);
   * null while no report was read, absent from older tgd versions. `temp_c10`: tenths of °C */
  battery?: { soc: number; charging: boolean; temp_c10: number } | null;
}

export type TgdResult = { ok: true; [k: string]: unknown } | { ok: false; error: string };

export async function tgd(dev: Device, args: string, bin = TGD): Promise<TgdResult> {
  if (dev.firmware?.enforcing) return tgdN3(dev, args, bin);
  const r = await dev.sh(`${bin} ${args} 2>&1`);
  return parseTgd(args, r);
}

function parseTgd(args: string, r: { out: string; code: number }): TgdResult {
  const line = r.out.trim().split("\n").filter((l) => l.startsWith("{")).pop();
  // a config reply carries passwords: never repeated in an error, whole or cut short
  const raw = args.startsWith("config") ? "" : r.out.trim().slice(-200);
  if (!line) return { ok: false, error: `tgd ${args.split(" ")[0]}: no answer (${raw || `exit ${r.code}`})` };
  try {
    return JSON.parse(line) as TgdResult;
  } catch {
    return { ok: false, error: `tgd ${args.split(" ")[0]}: bad answer (${line.length} bytes, not JSON)` };
  }
}

/** N3 Enforcing: tgd runs in u:r:dji_services:s0 via the service lane. A staged tgd under /data
 * is copied to a flat /vendor temp file first (data cannot be executed by dji_services). */
async function tgdN3(dev: Device, args: string, bin: string): Promise<TgdResult> {
  if (!dev.privileged) return { ok: false, error: "this connection has no dji_services service lane" };
  let cmd: string;
  if (bin !== TGD && bin.startsWith("/data/")) {
    cmd = `mount -o remount,rw /vendor 2>/dev/null || true; cp ${shq(bin)} /vendor/tg_stage_tgd && chmod 755 /vendor/tg_stage_tgd && TG_N3=1 /vendor/tg_stage_tgd ${args} 2>&1`;
  } else {
    const cur = await dev.sh("cat /data/tinkerglass/current 2>/dev/null || true");
    const name = cur.out.trim();
    if (!/^v[0-9A-Za-z._+-]+$/.test(name)) return { ok: false, error: "tgd: tinkerglass is not installed" };
    const flat = `/vendor/${device.n3.flat_prefix}${name}_bin~tgd`;
    cmd = `TG_N3=1 ${shq(flat)} ${args} 2>&1`;
  }
  try {
    return parseTgd(args, await dev.privileged(cmd));
  } catch (e) {
    return { ok: false, error: `tgd ${args.split(" ")[0]}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function tgdOk(dev: Device, args: string, bin = TGD): Promise<Record<string, unknown>> {
  const r = await tgd(dev, args, bin);
  if (!r.ok) throw new Error(r.error);
  return r;
}

/** null when tinkerglass is not installed (no tgd on the goggles). */
export async function status(dev: Device): Promise<TgdStatus | null> {
  if (dev.firmware?.enforcing) {
    const cur = await dev.sh("cat /data/tinkerglass/current 2>/dev/null || true");
    if (!cur.out.trim()) return null;
    const j = await tgd(dev, "status");
    if (!j.ok) throw new Error(j.error);
    return j as unknown as TgdStatus;
  }
  // one round trip: whether tgd is there, and its status
  const r = await dev.sh(`if [ -x ${shq(TGD)} ]; then ${TGD} status 2>&1; else echo ${NO_TGD}; fi`);
  if (r.out.includes(NO_TGD)) return null;
  const line = r.out.trim().split("\n").filter((l) => l.startsWith("{")).pop();
  if (!line) throw new Error(`tgd status: no answer (${r.out.trim().slice(-200) || `exit ${r.code}`})`);
  const j = JSON.parse(line) as TgdResult;
  if (!j.ok) throw new Error(j.error);
  return j as unknown as TgdStatus;
}
const NO_TGD = "TG_NO_TGD";

export const isHealthy = (s: TgdStatus | null) => !!s?.session.running && /healthy=1/.test(s.session.info ?? "");

/** The module the last crash points at, from "…; suspect=<id>; …" */
export function suspect(s: TgdStatus | null): string | null {
  const m = s?.last_crash?.match(/suspect=([A-Za-z0-9._-]+)/);
  return m && m[1] !== "unknown" ? m[1] : null;
}

export async function log(dev: Device, lines = 300): Promise<string> {
  const r = await tgd(dev, `log -n ${lines}`);
  return r.ok ? String(r.log ?? "") : "";
}

export async function journal(dev: Device, text: string): Promise<void> {
  await tgd(dev, `journal ${shq(text.replace(/[\r\n]/g, " ").slice(0, 300))}`);
}

/** Start a session now, the way boot does: `tgd` (and with it the modded UI, the mods and
 * the apps) in the stock UI's domain (`su` may `runcon` into it only while permissive). init only
 * knows our service after the boot trigger made it parse the rc, and `setprop` reports success
 * either way, so `ctl.start` is no path here. */
export async function start(dev: Device): Promise<void> {
  if (dev.firmware?.enforcing) { await tgdOk(dev, "start --detach"); return; }
  await tgdOk(dev, "start --detach", `runcon ${device.init.session_domain} ${TGD}`);
}

/** Put the goggles into the tinkerglass USB mode now, without a power-on start (the mode a boot
 * start enters by itself). `tgd usb switch` runs in the session's domain like `start` (init's
 * property service only lets that domain change the USB config), answers first and switches
 * about three seconds later, which ends this ADB connection: the goggles come back as the same
 * USB device with the control interfaces, and stay in the mode until the next power-cycle. */
export async function switchUsb(dev: Device): Promise<{ switching: boolean }> {
  if (dev.firmware && !dev.firmware.usbMode)
    throw new Error(`the tinkerglass USB mode is not supported on firmware ${dev.firmware.version ?? "unknown"}`);
  if (dev.firmware?.enforcing) throw new Error("the tinkerglass USB mode is not supported on this Enforcing firmware");
  const r = await tgd(dev, "usb switch", `runcon ${device.init.session_domain} ${TGD}`);
  if (!r.ok) throw new Error(r.error);
  return { switching: r.switching === true };
}
