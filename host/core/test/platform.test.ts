// Model detection and the refusal of models this build cannot install or run (Goggles 2, zv900).
import assert from "node:assert/strict";
import { test } from "node:test";
import { device, firmwareInfo, g2FirmwareInfoFromBuild, g2Root, platformFirmwareInfo, platformFromProduct, platformInfo, tgdPath, versionRoot } from "../src/contract.ts";
import { connected, g2DevmemScript, g2SelinuxSwitch, requireSupportedPlatform } from "../src/selinux.ts";
import { install, reloadSession, setBootMode, setConfig, setSafeMode, startSession, uninstall, writeData } from "../src/install.ts";
import type { Device } from "../src/device.ts";

function reported(product: string, build = "10.00.81.97", opts: { permissive?: boolean } = {}) {
  const commands: string[] = [];
  let mode = opts.permissive ? "Permissive" : "getenforce: Couldn't get enforcing status: Permission denied";
  const unexpected = async (cmd: string): Promise<never> => {
    commands.push(cmd);
    throw new Error(`unexpected device command: ${cmd}`);
  };
  const dev: Device & { commands: string[] } = {
    label: "goggles 2",
    commands,
    async sh(cmd) {
      commands.push(cmd);
      if (/^getprop ro\.product\.device/.test(cmd)) return { out: `${product}\n`, code: 0 };
      if (/^getprop ro\.dji\.build\.version/.test(cmd)) return { out: `${build}\n`, code: 0 };
      if (/^getenforce/.test(cmd)) return { out: `${mode}\n`, code: 0 };
      if (cmd.includes("devmem 0x12c85b4 32")) { mode = "Permissive"; return { out: "", code: 0 }; }
      return unexpected(cmd) as Promise<never>;
    },
    push: unexpected,
    pull: unexpected,
  };
  return dev;
}

test("contract names Goggles 2 separately from this build's target", () => {
  assert.equal(device.platform, "zv902");
  assert.deepEqual(platformInfo("zv902"), { id: "zv902", name: "DJI Goggles 3", product: "e3t_zv902", supported: true });
  assert.deepEqual(platformInfo("zv900"), { id: "zv900", name: "DJI Goggles 2", product: "e3t_zv900", supported: false });
  assert.equal(platformInfo("missing"), null);
  assert.deepEqual(platformFromProduct(""), { id: "", name: "Unknown goggles", product: "", supported: false });
  assert.equal(platformFromProduct(" E3T_ZV900 ").id, "zv900");
  assert.equal(platformFromProduct("e3t_zv900").supported, false);
  assert.deepEqual(platformFromProduct("e3t_other"), { id: "e3t_other", name: "Unknown goggles", product: "e3t_other", supported: false });
  const g2 = platformFirmwareInfo(platformFromProduct("e3t_zv900"), null);
  assert.equal(g2.platform, "zv900");
  assert.equal(g2.platformSupported, false);
  assert.equal(g2.installLayout, "data");
  assert.deepEqual(g2.selinuxState, []);
  assert.equal(g2.bootStart, false);
  assert.equal(firmwareInfo("01.00.1600").platformSupported, true);
  assert.equal(firmwareInfo("01.00.1600").installLayout, "vendor");
});

test("a missing model query is unsupported, not this build's target", async () => {
  const dev: Device = {
    label: "no model",
    async sh(cmd) {
      if (/^getprop ro\.product\.device/.test(cmd)) return { out: "\n", code: 0 };
      return { out: "getenforce: Permission denied\n", code: 0 };
    },
    async push() {}, async pull() { return new Uint8Array(); },
  };
  await connected(dev);
  assert.equal(dev.firmware?.platformSupported, false);
  assert.equal(dev.permissive, false);
  assert.throws(() => requireSupportedPlatform(dev), /model could not be read.*nothing was changed on the goggles/);
});

test("connecting to Goggles 2: build 10.00.81.84 uses the data-only runtime and build-scoped switch; unknown builds stay read-only", async () => {
  const dev = reported("e3t_zv900", "10.00.81.84");
  await connected(dev);
  assert.equal(dev.firmware?.platform, "zv900");
  assert.equal(dev.firmware?.platformName, "DJI Goggles 2");
  assert.equal(dev.firmware?.version, "01.12.0000");
  assert.equal(dev.firmware?.platformSupported, true);
  assert.equal(dev.firmware?.installLayout, "data");
  assert.equal(dev.firmware?.bootStart, true);
  assert.equal(dev.permissive, true);
  assert.ok(dev.commands.some((c) => /devmem 0x12c85b4 32/.test(c)));
  assert.ok(!dev.commands.some((c) => /\/vendor|\/cache|runcon/.test(c)));
  assert.doesNotThrow(() => requireSupportedPlatform(dev));
  assert.equal(tgdPath(dev.firmware), "/data/tinkerglass/current/bin/tgd");
  assert.equal(versionRoot(dev.firmware), "/data/tinkerglass");

  const old = reported("e3t_zv900", "10.00.81.97");
  await connected(old);
  assert.equal(old.firmware?.version, "01.14.0000");
  assert.equal(old.firmware?.platformSupported, false);
  assert.equal(old.permissive, false);
  assert.ok(!old.commands.some((c) => /devmem|\/vendor|\/cache|runcon/.test(c)), old.commands.join("\n"));
  assert.throws(() => requireSupportedPlatform(old), /DJI Goggles 2 build 10\.00\.81\.97 has no verified data-only runtime or SELinux switch in this build; nothing was changed on the goggles\./);
});

test("every install or session step refuses an unsupported Goggles 2 build before talking to the device", async () => {
  const dev = reported("e3t_zv900", "10.00.81.97");
  await connected(dev);
  const before = dev.commands.length;
  const why = /DJI Goggles 2 build 10\.00\.81\.97 has no verified data-only runtime or SELinux switch in this build/;
  const bundle = {
    meta: { schema: 2 as const, name: "tinkerglass" as const, version: "0.1.0", sdk: device.sdk,
      runtime: { files: [] }, mods: [] },
    files: new Map<string, Uint8Array>(),
    source: "local" as const,
  };
  const opts = { firmware: dev.firmware!, target: "vendor" as const, log: () => {} };
  await assert.rejects(install(dev, bundle, { mods: [], bootStart: false }, opts), why);
  await assert.rejects(startSession(dev, { log: () => {} }), why);
  await assert.rejects(reloadSession(dev, { log: () => {} }), why);
  await assert.rejects(setBootMode(dev, "on"), why);
  await assert.rejects(setBootMode(dev, "never"), why);
  await assert.rejects(setSafeMode(dev, true), why);
  await assert.rejects(uninstall(dev, false, () => {}), why);
  await assert.rejects(setConfig(dev, "background", { enabled: "0" }), why);
  await assert.rejects(writeData(dev, "background", "image", new Uint8Array()), why);
  assert.equal(dev.commands.length, before, "no command reached the goggles");
});

test("Goggles 2 SELinux switch is scoped to build 10.00.81.84 and reads the enforce word first", async () => {
  const cfg = g2Root.selinux.builds["10.00.81.84"];
  assert.deepEqual(cfg, { address: "0x12c85b4", width: 32, enforce: 1, permissive: 0 });
  const script = g2DevmemScript(cfg);
  assert.match(script, /devmem 0x12c85b4 32/);
  assert.match(script, /\[ "\$N" -eq 1 \].*devmem 0x12c85b4 32 0/);
  assert.equal(g2Root.selinux.builds["10.00.81.97"], undefined);
  assert.throws(() => g2DevmemScript({ ...cfg, width: 8 }), /bad Goggles 2 SELinux switch/);

  const fw = g2FirmwareInfoFromBuild("10.00.81.84");
  assert.equal(fw.build, "10.00.81.84");
  assert.equal(fw.version, "01.12.0000");
  assert.equal(fw.status, "supported");
  assert.equal(fw.latest, "01.12.0000");
  assert.equal(g2FirmwareInfoFromBuild("10.00.81.97").status, "untested");
  assert.equal(g2FirmwareInfoFromBuild("10.00.81.97").latest, "01.12.0000");
  assert.equal(g2FirmwareInfoFromBuild("10.00.81.84|display").build, "10.00.81.84");
  assert.equal(g2FirmwareInfoFromBuild("10.00.81.97").version, "01.14.0000");
  assert.equal(g2FirmwareInfoFromBuild("10.00.99.99").version, null);
  const commands: string[] = [];
  let mode = "getenforce: Permission denied";
  const dev: Device = {
    label: "g2",
    async sh(cmd) {
      commands.push(cmd);
      if (cmd.startsWith("getenforce")) return { out: `${mode}\n`, code: 0 };
      if (cmd.includes("devmem 0x12c85b4 32")) { mode = "Permissive"; return { out: "", code: 0 }; }
      return { out: "unexpected\n", code: 1 };
    },
    async push() {},
    async pull() { return new Uint8Array(); },
  };
  assert.equal(await g2SelinuxSwitch(dev, fw), "Permissive");
  assert.ok(commands.some((c) => /devmem 0x12c85b4 32 2>/.test(c)));
  assert.equal(commands.filter((c) => c.includes("devmem")).length, 1);

  const unknown = g2FirmwareInfoFromBuild("10.00.81.97");
  const other = { ...dev, async sh(cmd: string) { commands.push(cmd); return { out: "getenforce: Permission denied\n", code: 0 }; } };
  assert.equal(await g2SelinuxSwitch(other, unknown), "unknown");
  assert.ok(!commands.slice(commands.length - 3).some((c) => c.includes("devmem")));
});
