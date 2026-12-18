import test from "node:test";
import assert from "node:assert/strict";
import { fmtSpeed, fromDisplay, speedTimeIsValid, speedUnitFor, toDisplay, unitLabel } from "../src/lib/units.ts";

test("speeds can use millimeters while lengths use inches", () => {
  const speed = speedUnitFor("in", "mm/s");
  assert.equal(unitLabel("mm/s", "in", speed), "mm/s");
  assert.equal(unitLabel("mm", "in", speed), "in");
  assert.equal(fmtSpeed(350, speed), "350 mm/s");
  assert.equal(toDisplay(25.4, "mm", "in", speed), 1);
  assert.equal(fromDisplay(350, "mm/s", "in", speed), 350);
  assert.equal(fromDisplay(21000, "mm/s", "in", speedUnitFor("in", "mm/min")), 350);
  assert.equal(speedUnitFor("mm", "in/min"), "in/min");
});

test("existing speed preferences still follow the length setting", () => {
  assert.equal(speedUnitFor("in", "auto"), "in/min");
  assert.equal(speedUnitFor("mm", "auto"), "mm/s");
  assert.equal(speedUnitFor("in", "s"), "in/s");
  assert.equal(speedUnitFor("mm", "min"), "mm/min");
  assert.equal(speedUnitFor("mm", "bad"), "mm/s");
  assert.equal(speedTimeIsValid("mm/s"), true);
  assert.equal(speedTimeIsValid("constructor"), false);
});
