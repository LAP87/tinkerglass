// Goggles 2 stock-mode DUML root-ADB flow: pure packets, frame splitting and contract lookups.
import assert from "node:assert/strict";
import { test } from "node:test";
import { g2FirmwareInfo, g2FirmwareInfoFromBuild, g2Root } from "../src/contract.ts";
import { CMD_TYPE_REPLY, frame, makePkt, takeFrames } from "../src/duml.ts";
import {
  g2RootSteps, g2SetSsidPacket, g2VersionPacket, isG2Ignored, isG2Reply, looksLikeG2Identity,
  parseG2Ssid, parseG2Version,
} from "../src/g2.ts";

const bytes = (s: string) => new TextEncoder().encode(s);
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

test("Goggles 2 packets match the stock-mode protocol and gate on V01.05", () => {
  assert.equal(hex(g2VersionPacket(0x6101)), "550d04332abc01614000015424");
  const original = bytes("DJI-ZV900-0000");
  const steps = g2RootSteps(original);
  assert.deepEqual(steps.map((s) => s.label), ["inject", "flush", "restore", "confirm"]);
  assert.equal(hex(steps[0].packet),
    "5528040d2a1b03614007081a270a746f756368202f646174612f656e61626c655f7576630a278bd2");
  assert.equal(hex(steps[1].packet),
    "551604fc2a1b046140070808270a73796e630a2730c7");
  const payload = (p: Uint8Array) => Array.from(p.slice(11, p.length - 2));
  assert.deepEqual(payload(steps[2].packet), [original.length, ...original]);
  assert.deepEqual(payload(steps[3].packet), []);
  assert.deepEqual(payload(steps[0].packet), [26, ...bytes("'\ntouch /data/enable_uvc\n'")]);
  assert.deepEqual(payload(steps[1].packet), [8, ...bytes("'\nsync\n'")]);

  const version = parseG2Version(new Uint8Array([0, 18, ...bytes("zv900 gl Ver.05"), 0, 0, 70, 0, 0, 0]));
  assert.deepEqual(version, { build: 70, name: "zv900 gl Ver.05" });
  assert.equal(parseG2Version(new Uint8Array([0, 18, ...bytes("zv300 gl Ver.A"), 0, 0, 90, 0, 0, 0])), null);
  assert.deepEqual(parseG2Ssid(new Uint8Array([0, 3, 0x61, 0x62, 0x63])), bytes("abc"));
  assert.equal(parseG2Ssid(new Uint8Array([1, 3, 0x61, 0x62, 0x63])), null);
  assert.throws(() => g2RootSteps(bytes("bad'name")), /cannot be restored safely/);
  assert.throws(() => g2SetSsidPacket(1, new Uint8Array(0)), /network name/);

  assert.equal(g2FirmwareInfo(70).version, "01.05.0000");
  assert.equal(g2FirmwareInfo(81).version, "01.14.0000");
  assert.equal(g2FirmwareInfoFromBuild("10.00.81.84").version, "01.12.0000");
  assert.equal(g2FirmwareInfoFromBuild("10.00.81.84|ignored").version, "01.12.0000");
  assert.equal(g2FirmwareInfoFromBuild("unknown").version, null);
  assert.equal(looksLikeG2Identity("zv900", "01.05.0000"), true);
  assert.equal(looksLikeG2Identity("wm170", "01.12.0000"), true);
  assert.equal(looksLikeG2Identity("wm170", "01.00.1600"), false);
});

test("G2 reply matching and ignored command sets", () => {
  const packet = g2VersionPacket(0x6101);
  const reply = frame([g2Root.duml.version_target, g2Root.duml.sender, 0x01, 0x61, CMD_TYPE_REPLY, 0, 1, 0]);
  const { frames } = takeFrames(new Uint8Array([...packet, ...reply]));
  assert.equal(frames.length, 2);
  assert.equal(isG2Reply(frames[1], 0, 1, 0x6101, g2Root.duml.version_target), true);
  assert.equal(isG2Reply(frames[1], 0, 1, 0x6102, g2Root.duml.version_target), false);
  assert.equal(isG2Ignored(frames[1]), false);
  const ignored = frame([0x2a, 0x2a, 0x10, 0x27, CMD_TYPE_REPLY, 0, 129]);
  assert.equal(isG2Ignored(takeFrames(ignored).frames[0]), true);
});

test("takeFrames splits glued frames, skips garbage and keeps a partial tail", () => {
  const a = g2VersionPacket(1), b = g2SetSsidPacket(2, bytes("abc"));
  const blob = new Uint8Array([0x55, 0xff, ...a, ...b, ...a.slice(0, 5)]);
  const { frames, rest } = takeFrames(blob);
  assert.equal(frames.length, 2);
  assert.equal(frames[1].cmdSet, 7);
  assert.equal(frames[1].cmdId, 8);
  assert.deepEqual(Array.from(rest), Array.from(a.slice(0, 5)));
  const bad = makePkt(0x1b, 7, 8, [1, 0x61], 0x40, 3);
  bad[bad.length - 1] ^= 0xff;
  assert.equal(takeFrames(bad).frames.length, 0);
});

test("takeFrames rejects a bad header CRC before waiting for its advertised length", () => {
  const good = g2VersionPacket(1);
  const { frames, rest } = takeFrames(new Uint8Array([0x55, 0xff, 0x07, 0x00, ...good]));
  assert.equal(frames.length, 1);
  assert.equal(rest.length, 0);
});
