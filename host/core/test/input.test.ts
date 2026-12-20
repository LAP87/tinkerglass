// Buttons/touch gestures injected by the host (`tg dev key`, `tg ui`, web Remote).
import assert from "node:assert/strict";
import { test } from "node:test";
import { keyPlatform, keyScript } from "../src/input.ts";

test("Goggles 3 key script uses the contract evdev key", () => {
  const down = keyScript("DOWN", "tap", 100, "zv902");
  assert.match(down, /sendevent \/dev\/input\/event3 1 103 1 && sendevent \/dev\/input\/event3 0 0 0/);
  assert.match(down, /sleep 0\.10/);
});

test("Goggles 2 key script drives the touchpad with tap, swipe and two-finger gestures", () => {
  const tap = keyScript("OK", "tap", 100, "zv900");
  assert.match(tap, /sendevent \/dev\/input\/event7 3 57 1/);
  assert.match(tap, /3 53 660/);
  assert.match(tap, /sleep 0\.10/);
  assert.match(tap, /3 57 -1/);
  const down = keyScript("DOWN", "tap", 100, "zv900");
  assert.match(down, /3 54 1122/);
  assert.doesNotMatch(down, /3 53 1122/);
  const left = keyScript("LEFT", "tap", 100, "zv900");
  assert.match(left, /3 53 198/);
  const back = keyScript("BACK", "tap", 100, "zv900");
  assert.match(back, /3 57 1/);
  assert.match(back, /3 57 2/);
  assert.match(back, /3 53 580/);
  assert.match(back, /3 53 740/);
  assert.match(back, /3 57 -1/);
});

test("the platform comes from the connected firmware", () => {
  assert.equal(keyPlatform({ firmware: { platform: "zv900" } }), "zv900");
  assert.equal(keyPlatform({ firmware: { platform: "zv902" } }), "zv902");
  assert.equal(keyPlatform(undefined), "zv902");
});
