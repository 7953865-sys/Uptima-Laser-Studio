import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLbdev } from "../src/lib/lbdev.ts";

const parse = (device) => parseLbdev(JSON.stringify({ DeviceList: [device] }))[0];

test("the LightBurn TCP_R device format carries the Bridge independently of rotary settings", () => {
  const laser = { Name: "Ruida", Type: "TCP_R", DisplayName: "Test Ruida", Info: "192.0.2.30", Width: 500, Height: 300, MirrorX: true, MirrorY: true };
  for (const rotaryIsChuck of [true, false]) {
    const profile = parse({ ...laser, Settings: { rotaryIsChuck } });
    assert.equal(profile.name, "Test Ruida");
    assert.equal(profile.patch.controller, "ruida");
    assert.equal(profile.patch.origin, "rearRight");
    assert.equal(profile.patch.bedW, 500);
    assert.equal(profile.patch.connKind, "virtual");
    assert.equal(profile.patch.address, "");
    assert.deepEqual(profile.patch.lightBurnBridge, { host: "192.0.2.30" });
  }
});

test("a profile name by itself does not change direct Ruida or unrelated hardware", () => {
  for (const device of [{ Name: "Ruida", Type: "TCP" }, { Name: "GRBL", Type: "TCP_R" }]) {
    assert.equal(parse({ ...device, DisplayName: "Bridge" }).patch.lightBurnBridge, undefined);
  }
});

test("invalid address text keeps the Bridge label without creating a destination", () => {
  const profile = parse({ Name: "Ruida", Type: "TCP_R", Info: "999.0.2.30" });
  assert.deepEqual(profile.patch.lightBurnBridge, {});
  assert.equal(profile.patch.connKind, "virtual");
  assert.equal(profile.patch.address, "");
});
