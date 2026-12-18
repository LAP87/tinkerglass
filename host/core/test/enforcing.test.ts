// N3 Enforcing permanent install: flat /vendor mirrors + /data version tree + dji_services lane.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { linuxC } from "../../testing.ts";
import { buildHostTgd, fakeEnv, makeFakeRoot } from "../../../device/runtime/tgd/test/hostbuild.ts";
import { readBundle, sha256Hex, writeBundle, type BundleMeta, type FileEntry } from "../src/bundle.ts";
import { device, firmwareInfo, n3 } from "../src/contract.ts";
import { status } from "../src/tgd.ts";
import { install, setBootMode, startSession, uninstall } from "../src/install.ts";
import { connected, requireAccess, stayedEnforcing } from "../src/selinux.ts";
import { validateManifest } from "../src/mod/manifest.ts";
import { FakeGoggles } from "./fake.ts";
import { tmpDir } from "../../leftovers.ts";

const { after, before, test } = linuxC;
const TMP = tmpDir("enforcing-");
const TGD = join(TMP, "tgd");
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const roots: string[] = [];
before(() => buildHostTgd(REPO, TGD));
after(() => {
  for (const r of roots) spawnSync(TGD, ["stop"], { env: fakeEnv(r) });
  rmSync(TMP, { recursive: true, force: true });
});

const fwN3 = firmwareInfo("01.00.0900");
const quiet = () => {};

function n3Device(): FakeGoggles {
  const root = mkdtempSync(join(TMP, "root-"));
  makeFakeRoot(root);
  roots.push(root);
  const dev = new FakeGoggles(root);
  dev.n3 = true;
  dev.build = "10.00.59.41";
  return dev;
}

async function bundle(version: string) {
  const files = new Map<string, Uint8Array>();
  const entry = async (path: string, data: Uint8Array | string, label: FileEntry["label"], mode: FileEntry["mode"] = "0644") => {
    const b = typeof data === "string" ? new TextEncoder().encode(data) : data;
    files.set(path, b);
    return { path, sha256: await sha256Hex(b), size: b.length, mode, label } satisfies FileEntry;
  };
  const meta: BundleMeta = {
    schema: 2, name: "tinkerglass", version, sdk: device.sdk,
    runtime: {
      files: [
        await entry("bin/tgd", new Uint8Array(readFileSync(TGD)), "exec", "0755"),
        await entry("lib/loader.so", "loader", "lib"),
        await entry("lib/bootstrap.so", "bootstrap", "lib"),
        await entry("boot.rc", "service tinkerglass_boot /system/bin/dji_glasses\n    setenv LD_PRELOAD /vendor/tg_bootstrap.so\n    setenv TG_TGD_ARG boot\n    setenv TG_N3 1\n", "file"),
      ],
    },
    mods: [{
      manifest: validateManifest({ schema: 2, id: "core.display", name: "Display", version, summary: "s", build: { preload: { src: ["d.c"] } } }),
      files: [await entry("core/display.so", "display " + version, "lib")],
    }],
  };
  return readBundle(writeBundle(meta, files), "official");
}

test("N3 firmware flags and Enforcing access matrix", () => {
  assert.equal(fwN3.version, "01.00.0900");
  assert.equal(fwN3.enforcing, true);
  assert.equal(fwN3.usbMode, false);
  assert.equal(fwN3.platform, "zv300");
  assert.equal(fwN3.bootStart, true);
  const g3 = firmwareInfo("01.00.1600");
  assert.equal(g3.enforcing, false);
  assert.equal(g3.usbMode, true);
  assert.match(stayedEnforcing(fwN3), /Enforcing install layout/);
  assert.match(stayedEnforcing(g3), /installing and starting the mods don't/);
  const dev = n3Device();
  dev.firmware = fwN3;
  dev.permissive = false;
  requireAccess(dev, "install");
  requireAccess(dev, "start");
  requireAccess(dev, "uninstall");
  requireAccess(dev, "boot");
  assert.throws(() => requireAccess(dev, "ram"), /RAM try needs permissive/);
  assert.throws(() => requireAccess(dev, "usb"), /USB mode is not supported/);
  const old = { ...fwN3, enforcing: false };
  dev.firmware = old;
  assert.throws(() => requireAccess(dev, "install"), /installing and starting the mods don't/);
});

test("N3 Enforcing install/start/boot/uninstall uses the flat layout and the privileged lane", async () => {
  const dev = n3Device();
  await connected(dev);
  assert.equal(dev.firmware?.version, "01.00.0900");
  assert.equal(dev.permissive, false);
  assert.ok(!dev.commands.some((c) => /busybox devmem/.test(c)), "no /dev/mem switch on N3");
  const res = await install(dev, await bundle("0.1.0"), { mods: [], bootStart: true }, { firmware: fwN3, target: "vendor", log: quiet });
  assert.equal(res.ok, true, res.error);
  const s = await status(dev);
  assert.equal(s?.version, "0.1.0");
  assert.equal(s?.session.running, true);
  assert.equal(s?.boot_start_installed, true);
  assert.equal(s?.armed, true);
  assert.equal(readFileSync(join(dev.root, "data/tinkerglass/current"), "utf8").trim(), res.plan.dir);
  assert.ok(!existsSync(join(dev.root, "vendor/tinkerglass")), "no directory under /vendor");
  const flat = readdirSync(join(dev.root, "vendor")).filter((f) => f.startsWith("tgv_"));
  assert.ok(flat.includes(`tgv_${res.plan.dir}_bin~tgd`), flat.join(","));
  assert.ok(flat.includes(`tgv_${res.plan.dir}_lib~bootstrap.so`));
  assert.ok(readFileSync(join(dev.root, "vendor/tg_boot.rc"), "utf8").includes("/vendor/tg_bootstrap.so"));
  assert.ok(existsSync(join(dev.root, "vendor/tg_bootstrap.so")));
  assert.ok(dev.privilegedCommands.length > 0, "tgd commands ran in dji_services");
  assert.ok(!dev.commands.some((c) => /runcon /.test(c)), "no runcon under enforcing");
  const trigger = readFileSync(join(dev.root, "cache/upgrade_test/UP_INFO_BLK_UP_TEST_SAVED_CMD"), "utf8");
  assert.match(trigger, /ctl\.loadrc \/vendor\/tg_boot\.rc/);
  assert.match(trigger, /dji\.tinkerglass\.boot 1/);
  assert.match(trigger, /upgrade_test/);

  const off = await setBootMode(dev, "off");
  assert.equal(off.ok, true);
  assert.equal((await status(dev))?.armed, false);
  assert.equal((await startSession(dev, { log: quiet })).ok, true);
  const removed = await uninstall(dev, true, quiet);
  assert.equal(removed.left, 0);
  assert.equal(await status(dev), null);
  assert.ok(!readdirSync(join(dev.root, "vendor")).some((f) => f.startsWith("tgv_") || f.startsWith("tg_")), "flat vendor files removed");
  assert.ok(!existsSync(join(dev.root, "data/tinkerglass/current")));
});

test("N3 Enforcing unhealthy update rolls back to the previous flat version", async () => {
  const dev = n3Device();
  await connected(dev);
  const first = await install(dev, await bundle("0.1.0"), { mods: [], bootStart: false }, { firmware: fwN3, target: "vendor", log: quiet });
  assert.equal(first.ok, true, first.error);
  const firstDir = first.plan.dir;
  writeFileSync(join(dev.root, "ui.mode"), "silent");
  const res = await install(dev, await bundle("0.2.0"), { mods: [], bootStart: false }, { firmware: fwN3, target: "vendor", log: quiet, healthTimeoutMs: 4000 });
  assert.equal(res.ok, false);
  assert.equal(res.rolledBack, true, res.error);
  assert.equal(readFileSync(join(dev.root, "data/tinkerglass/current"), "utf8").trim(), firstDir);
  const s = await status(dev);
  assert.equal(s?.dir, firstDir);
  assert.deepEqual(s?.other_versions, [], "the failed new version and its flat mirrors are gone");
  const flat = readdirSync(join(dev.root, "vendor")).filter((f) => f.startsWith("tgv_"));
  assert.ok(flat.length > 0 && flat.every((f) => !f.includes("v0.3.0-") && f.includes(firstDir)), flat.join(","));
  rmSync(join(dev.root, "ui.mode"), { force: true });
  assert.equal((await startSession(dev, { log: quiet })).ok, true);
});

test("N3 uninstall removes our boot trigger without a separate boot off", async () => {
  const dev = n3Device();
  await connected(dev);
  const res = await install(dev, await bundle("0.1.0"), { mods: [], bootStart: true }, { firmware: fwN3, target: "vendor", log: quiet });
  assert.equal(res.ok, true, res.error);
  const dir = join(dev.root, "cache/upgrade_test");
  assert.ok(existsSync(join(dir, "UP_INFO_BLK_UP_TEST_SAVED_CMD")), "boot trigger planted");
  const removed = await uninstall(dev, false, quiet);
  assert.equal(removed.left, 0);
  assert.equal(existsSync(join(dir, "UP_INFO_BLK_UP_TEST_SAVED_CMD")), false, "boot trigger removed for another custom OS");
  const info = existsSync(join(dir, "upgrade_info")) ? readFileSync(join(dir, "upgrade_info"), "utf8") : "";
  assert.doesNotMatch(info, /client_saved_cmd_size/, "trigger tag removed");
  assert.equal(await status(dev), null);
});

test("N3 uninstall keeps a foreign upgrade_test boot trigger untouched", async () => {
  const dev = n3Device();
  await connected(dev);
  const res = await install(dev, await bundle("0.1.0"), { mods: [], bootStart: false }, { firmware: fwN3, target: "vendor", log: quiet });
  assert.equal(res.ok, true, res.error);
  const dir = join(dev.root, "cache/upgrade_test");
  mkdirSync(dir, { recursive: true });
  const cmd = "/system/bin/sh /data/raven/cache_boot.sh # upgrade_test";
  writeFileSync(join(dir, "upgrade_info"), `upgrade_tag:client_saved_cmd_size\nvalue:0x${cmd.length.toString(16)}\n`);
  writeFileSync(join(dir, "UP_INFO_BLK_UP_TEST_SAVED_CMD"), cmd);
  const removed = await uninstall(dev, true, quiet);
  assert.equal(removed.left, 0);
  assert.equal(readFileSync(join(dir, "UP_INFO_BLK_UP_TEST_SAVED_CMD"), "utf8"), cmd);
  assert.match(readFileSync(join(dir, "upgrade_info"), "utf8"), /client_saved_cmd_size/);
  assert.equal(await status(dev), null);
});
