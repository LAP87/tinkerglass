// TG_CURRENT_DIR in the loader and shared helpers: unset keeps the contract's current directory,
// set moves the loader's file paths and the settings schema to a data-only directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { linuxC } from "../../../../host/testing.ts";
import { tmpDir } from "../../../../host/leftovers.ts";
import { device } from "../../../../host/core/src/contract.ts";

const { after, before, test } = linuxC;

const HERE = dirname(fileURLToPath(import.meta.url));
const TMP = tmpDir("loader-current-");
const BIN = join(TMP, "current");

before(() => {
  execFileSync("cc", ["-DTG_HOST", "-O1", "-Wall", "-Wextra", "-Werror", "-Wno-format-truncation", "-std=gnu11",
    "-I", resolve(HERE, "../../../sdk"), "-I", resolve(HERE, "../../common"), "-o", BIN, resolve(HERE, "current_driver.c"),
    resolve(HERE, "../../common/tgc.c"), "-ldl", "-lpthread"]);
});
after(() => rmSync(TMP, { recursive: true, force: true }));

const schema = (value: string) =>
  `tinkerglass-settings\t1\nmod\tdemo\tDemo\nstring\tdemo\tkey\t${value}\tKey\n`;

function run(root: string, env: NodeJS.ProcessEnv) {
  const out = execFileSync(BIN, [], { env: { ...env, TG_ROOT: root }, encoding: "utf8" }).trim().split("\n");
  return Object.fromEntries(out.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}

test("unset or empty TG_CURRENT_DIR uses the contract's current path", () => {
  const root = mkdtempSync(join(TMP, "root-"));
  const base = join(root, device.paths.current);
  mkdirSync(base, { recursive: true });
  writeFileSync(join(base, "settings"), schema("base"));
  const clean = { ...process.env };
  delete clean.TG_CURRENT_DIR;
  for (const env of [clean, { ...clean, TG_CURRENT_DIR: "" }]) {
    assert.deepEqual(run(root, env), {
      current: device.paths.current,
      core: join(root, device.paths.current, "core"),
      mod: join(root, device.paths.current, "mods/demo"),
      config: join(root, device.paths.config, "demo.conf"),
      value: "base",
    });
  }
});

test("a relative or oversized TG_CURRENT_DIR falls back to the contract path", () => {
  const root = mkdtempSync(join(TMP, "root-"));
  const base = join(root, device.paths.current);
  mkdirSync(base, { recursive: true });
  writeFileSync(join(base, "settings"), schema("base"));
  for (const value of ["relative/current", "/" + "x".repeat(300)]) {
    const out = run(root, { ...process.env, TG_CURRENT_DIR: value });
    assert.equal(out.current, device.paths.current);
    assert.equal(out.value, "base");
  }
});

test("TG_CURRENT_DIR moves the loader's file paths and the config schema lookup", () => {
  const root = mkdtempSync(join(TMP, "root-"));
  const current = "/data/tinkerglass/current";
  mkdirSync(join(root, device.paths.current), { recursive: true });
  writeFileSync(join(root, device.paths.current, "settings"), schema("base"));
  mkdirSync(join(root, current), { recursive: true });
  writeFileSync(join(root, current, "settings"), schema("override"));
  assert.deepEqual(run(root, { ...process.env, TG_CURRENT_DIR: current }), {
    current,
    core: join(root, current, "core"),
    mod: join(root, current, "mods/demo"),
    config: join(root, device.paths.config, "demo.conf"),
    value: "override",
  });
});
