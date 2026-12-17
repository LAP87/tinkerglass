/// <reference types="w3c-web-usb" />
// Enable root ADB over USB with DJI's own DUML command (ported from toolya's
// WebUSB client). Works with navigator.usb in the browser and with the `usb`
// package's WebUSB implementation in Node. Sends the firmware's known cmd_id
// only; the 0x60–0x6F scan of unknown commands needs allowScan (Developer mode).
import { device as contract, firmware, firmwareInfo, type FirmwareInfo } from "./contract.ts";
import { crc8, crc16, enablePlan, n3BlackboxCommand, parseHandshake, type DumlPort } from "./duml.ts";
import { sleep } from "./device.ts";

export interface EnableResult {
  alreadyEnabled: boolean;
  firmware: FirmwareInfo;
  deviceName?: string | null;
  cmdId?: number;
}

export interface EnableOpts {
  log: (s: string) => void;
  /** Pick the device (default: requestDevice with DJI's vendor id). */
  pick?: () => Promise<USBDevice>;
  /** Called after the handshake; return false to stop before enabling. */
  confirmFirmware: (fw: FirmwareInfo) => Promise<boolean>;
  allowScan?: boolean;
}

export class UsbClaimError extends Error {
  readonly reason?: string;
  constructor(reason?: string) {
    super(`could not claim the goggles' DUML USB interface${reason ? ` (${reason})` : ""} — on Windows Interface 4 needs WinUSB (Zadig), on Linux check the udev rule for 2ca3, or close other programs using the goggles`);
    this.name = "UsbClaimError";
    this.reason = reason;
  }
}

type Pipe = { iface: number; epOut: number; epIn: number };

export function adbInterfacePresent(d: USBDevice): boolean {
  for (const intf of d.configuration?.interfaces ?? [])
    for (const alt of intf.alternates)
      if (alt.interfaceClass === 0xff && alt.interfaceSubclass === 0x42 && alt.interfaceProtocol === 0x01) return true;
  return false;
}

/** The DUML pipes to try. A port's interface number comes first, with the endpoints that interface
 * actually has: the endpoint numbers depend on the USB mode (stock and tinkerglass mode:
 * 0x04/0x85 on interface 4; DJI's ADB mode and older tinkerglass layouts differ). Then the
 * port's endpoint numbers wherever they are. */
export function resolvePipes(d: USBDevice, ports: DumlPort[]): Pipe[] {
  const pipes: Pipe[] = [];
  const add = (p: Pipe) => { if (!pipes.some((q) => q.iface === p.iface)) pipes.push(p); };
  const bulk = (alt: USBAlternateInterface, dir: USBDirection) => alt.endpoints.find((e) => e.direction === dir && e.type === "bulk")?.endpointNumber;
  for (const p of ports) {
    const intf = d.configuration?.interfaces.find((i) => i.interfaceNumber === p.iface);
    const alt = intf?.alternates[0];
    const o = alt && bulk(alt, "out"), i = alt && bulk(alt, "in");
    if (alt?.interfaceClass === 0xff && o !== undefined && i !== undefined) { add({ iface: p.iface, epOut: o, epIn: i }); continue; }
    let found: Pipe | undefined;
    outer: for (const x of d.configuration?.interfaces ?? [])
      for (const a of x.alternates) {
        const outs = a.endpoints.filter((e) => e.direction === "out").map((e) => e.endpointNumber);
        const ins = a.endpoints.filter((e) => e.direction === "in").map((e) => e.endpointNumber);
        if (outs.includes(p.epOut) && ins.includes(p.epIn)) { found = { iface: x.interfaceNumber, epOut: p.epOut, epIn: p.epIn }; break outer; }
      }
    add(found ?? { iface: p.iface, epOut: p.epOut, epIn: p.epIn });
  }
  return pipes;
}

async function handshake(d: USBDevice, pipe: Pipe, packets: Uint8Array[], initCount: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let done = false;
  let reading = true;
  const seen = () => new TextDecoder("latin1").decode(concat(chunks)).includes("</dji>");
  const reader = (async () => {
    while (reading) {
      try {
        const r = await d.transferIn(pipe.epIn, 1024);
        if (r.data?.byteLength) {
          chunks.push(new Uint8Array(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength)));
          if (seen()) { done = true; reading = false; }
        }
      } catch { break; }
    }
  })();
  for (let i = 0; i < packets.length && !done; i++) {
    try { await d.transferOut(pipe.epOut, packets[i] as BufferSource); } catch { break; }
    await sleep(i < initCount ? 50 : 60);
  }
  for (let i = 0; i < 20 && !done; i++) await sleep(50);
  reading = false;
  void reader;
  return concat(chunks);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Send packets until the device disconnects (= switched to ADB). */
async function sendUntilGone(usb: USB, d: USBDevice, pipe: Pipe, pkts: Uint8Array[], waitMs: number): Promise<number | null> {
  let gone = false;
  const onDisc = (e: USBConnectionEvent) => { if (e.device === d) gone = true; };
  usb.addEventListener("disconnect", onDisc);
  try {
    await sleep(200);
    for (const pkt of pkts) {
      try { await d.transferOut(pipe.epOut, pkt as BufferSource); } catch { return pkt[10]; }
      const end = Date.now() + (pkts.length === 1 ? waitMs : 200);
      while (!gone && Date.now() < end) await sleep(100);
      if (gone) return pkt[10];
    }
    return null;
  } finally {
    usb.removeEventListener("disconnect", onDisc);
  }
}

export async function enableAdb(usb: USB, opts: EnableOpts): Promise<EnableResult> {
  const { log } = opts;
  const d = opts.pick ? await opts.pick() : await usb.requestDevice({ filters: [{ vendorId: contract.usb.vid }] });
  log(`opening ${d.productName || "goggles"}…`);
  await d.open();
  if (d.configuration === null) await d.selectConfiguration(1);
  if (adbInterfacePresent(d)) {
    try { await d.close(); } catch { /* ignore */ }
    log("ADB is already enabled");
    return { alreadyEnabled: true, firmware: firmwareInfo(null), deviceName: d.productName };
  }

  const probe = enablePlan(firmware.adb_cmd_id, []);
  let live: Pipe | undefined;
  let fwVersion: string | undefined;
  let claimed = 0;
  let claimErr: string | undefined;
  for (const pipe of resolvePipes(d, probe.ports)) {
    try { await d.claimInterface(pipe.iface); } catch (e) {
      claimErr ??= e instanceof Error ? e.message : String(e);
      continue;
    }
    claimed++;
    log("handshake…");
    const hs = parseHandshake(await handshake(d, pipe, probe.handshake, probe.initCount));
    fwVersion ??= hs.firmware;
    if (hs.ok) { live = pipe; break; }
    try { await d.releaseInterface(pipe.iface); } catch { /* ignore */ }
  }
  if (!live) {
    try { await d.close(); } catch { /* ignore */ }
    if (claimed === 0) throw new UsbClaimError(claimErr);
    throw new Error("the goggles did not answer on any DUML interface — check the cable and that they are switched on");
  }
  const fw = firmwareInfo(fwVersion ?? null);
  log(`firmware ${fw.version ?? "unknown"} (${fw.status})`);
  if (!(await opts.confirmFirmware(fw))) {
    try { await d.close(); } catch { /* ignore */ }
    throw new Error("stopped before enabling ADB");
  }

  const plan = enablePlan(fw.adbCmdId, opts.allowScan ? firmware.scan_cmd_ids : []);
  log(`enabling ADB (cmd_id 0x${fw.adbCmdId.toString(16)})…`);
  let cmdId = await sendUntilGone(usb, d, live, [plan.enable], 5000);
  if (cmdId === null && opts.allowScan && plan.candidates.length) {
    log("no switch; scanning other cmd_ids (Developer mode)…");
    cmdId = await sendUntilGone(usb, d, live, plan.candidates, 0);
  }
  try { await d.close(); } catch { /* re-enumerating */ }
  if (cmdId === null) throw new Error("the goggles did not switch to ADB");
  log(`ADB enabled (cmd_id 0x${cmdId.toString(16)}); the goggles reconnect in about 5 s`);
  return { alreadyEnabled: false, firmware: fw, deviceName: d.productName, cmdId };
}


// ---- N3 fw 0900 dji_blackbox service lane (u:r:dji_services:s0) ----------------------------
// Runs one shell command as uid 0 in dji_services while ADB stays up: claims only the stock
// vendor interface 4 (bulk OUT 4 / IN 5), never reconfigures USB. The reply is a status byte;
// callers verify effects over ADB. Keeps a single IN transfer alive across read timeouts (both
// browser WebUSB and node-usb's WebUSB facade can't cancel an issued IN transfer).

export interface ServiceResult { reply: number | null; error?: string }

interface ParsedFrame { sender: number; receiver: number; seq: number; flags: number; cmdSet: number; cmdId: number; payload: Uint8Array<ArrayBufferLike> }

function parseFrames(buf: Uint8Array<ArrayBufferLike>): { frames: ParsedFrame[]; rest: Uint8Array<ArrayBufferLike> } {
  const frames: ParsedFrame[] = [];
  let i = 0;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0x55) { i++; continue; }
    const len = buf[i + 1] | ((buf[i + 2] & 0x03) << 8);
    if (len < 13 || i + len > buf.length) break;
    const raw = buf.subarray(i, i + len);
    let ok = crc8(raw.subarray(0, 3)) === raw[3];
    if (ok) {
      const want = crc16(raw.subarray(0, len - 2));
      ok = raw[len - 2] === (want & 0xff) && raw[len - 1] === (want >> 8);
    }
    if (ok) {
      frames.push({
        sender: raw[4], receiver: raw[5], seq: raw[6] | (raw[7] << 8), flags: raw[8],
        cmdSet: raw[9], cmdId: raw[10], payload: raw.slice(11, len - 2),
      });
      i += len;
    } else {
      i++;
    }
  }
  return { frames, rest: buf.slice(i) };
}

function concatBytes(a: Uint8Array<ArrayBufferLike>, b: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike> {
  if (!a.length) return b.slice();
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0); out.set(b, a.length);
  return out;
}

const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run one shell command over the N3 log-export lane. `usb` is navigator.usb or node-usb's
 * WebUSB; `device` optionally an already-open/granted USBDevice. */
export async function runN3ServiceCommand(
  usb: USB,
  opts: { command: string; serial?: string; timeoutMs?: number; device?: USBDevice },
): Promise<ServiceResult> {
  let d = opts.device;
  let openedHere = false;
  if (!d) {
    const all = await usb.getDevices();
    const cands = all.filter((x) => x.vendorId === 0x2ca3 && x.productId === 0x0020);
    const prefer = opts.serial ? cands.find((x) => x.serialNumber === opts.serial) : undefined;
    const ordered = prefer ? [prefer, ...cands.filter((x) => x !== prefer)] : cands;
    let laneErr: string | undefined;
    for (const x of ordered) {
      try {
        if (!x.opened) { await x.open(); }
        if (!x.configuration) await x.selectConfiguration(1);
        const lane = findLaneInterface(x);
        if (lane) { d = x; openedHere = true; break; }
        if (x.opened) await x.close().catch(() => {});
      } catch (e) { laneErr ??= e instanceof Error ? e.message : String(e); }
    }
    if (!d) return { reply: null, error: `N3 service interface not found${laneErr ? `: ${laneErr}` : " (is the goggles' ADB USB composition active?)"}` };
  }
  const dev = d;
  try {
    if (!dev.opened) { await dev.open(); openedHere = true; }
    if (!dev.configuration) await dev.selectConfiguration(1);
    const lane = findLaneInterface(dev);
    if (!lane) return { reply: null, error: "The N3 service interface (bulk 4/5) is not present" };
    try { await dev.claimInterface(lane.iface); }
    catch (e) { return { reply: null, error: `Could not claim the N3 service interface (${e instanceof Error ? e.message : e})` }; }
    try {
      const seq = 0xe000 + (Math.floor(Math.random() * 0x1000) & 0xfff);
      await dev.transferOut(lane.out, n3BlackboxCommand(opts.command, seq) as BufferSource);
      const timeout = opts.timeoutMs ?? 15000;
      const end = Date.now() + timeout;
      let pending: Promise<USBInTransferResult> | null = null;
      let acc: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
      while (Date.now() < end) {
        if (!pending) {
          pending = dev.transferIn(lane.in, 4096);
          pending.catch(() => {});
        }
        const r = await Promise.race([pending, sleepMs(Math.max(1, Math.min(250, end - Date.now()))).then(() => null)]);
        if (r === null) continue;
        pending = null;
        if (r.status !== "ok" || !r.data) continue;
        const chunk = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
        acc = concatBytes(acc, chunk);
        const { frames, rest } = parseFrames(acc);
        acc = rest;
        for (const f of frames) {
          if (f.sender === 0x5d && f.receiver === 0x0a && f.seq === seq && f.cmdSet === 0x19 && f.cmdId === 0x31) {
            const reply = f.payload.length ? f.payload[0] : null;
            if (reply === 0xd7) return { reply, error: "The N3 log export is busy" };
            if (reply === 0x00 || reply === 0xe8) return { reply };
            return { reply, error: `The N3 service command was refused (answer 0x${(reply ?? 0).toString(16).padStart(2, "0")})` };
          }
        }
      }
      // leave no pending transfer behind on timeout (browser cannot cancel; close at end anyway)
      return { reply: null, error: "The N3 service command did not answer" };
    } finally {
      await dev.releaseInterface(lane.iface).catch(() => {});
    }
  } catch (e) {
    return { reply: null, error: e instanceof Error ? e.message : String(e) };
  } finally {
    if (openedHere) await dev.close().catch(() => {});
  }
}

interface N3Lane { iface: number; out: number; in: number }
function findLaneInterface(d: USBDevice): N3Lane | null {
  for (const i of d.configuration?.interfaces ?? []) {
    const eps = i.alternate.endpoints;
    const o = eps.find((e) => e.direction === "out" && e.type === "bulk" && e.endpointNumber === 4);
    const n = eps.find((e) => e.direction === "in" && e.type === "bulk" && e.endpointNumber === 5);
    if (o && n) return { iface: i.interfaceNumber, out: 4, in: 5 };
  }
  return null;
}
