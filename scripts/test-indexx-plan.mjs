import assert from "node:assert/strict";
import { test } from "node:test";
import { planIndexX } from "../src/lib/indexXPlan.ts";

const table = { availableTravel: 425, direction: 1, settleMs: 50, returnToStart: false };

test("repeat marking counts the first mark at zero and only moves between fixtures", () => {
  const plan = planIndexX({ ...table, mode: "repeat", count: 20, pitch: 20 });
  assert.equal(plan.count, 20);
  assert.equal(plan.travel, 380);
  assert.equal(plan.finalPosition, 380);
  assert.equal(plan.settleMs, 950);
  assert.equal(plan.stopAt(0).position, 0);
  assert.equal(plan.stopAt(0).settleMs, 0);
  assert.equal(plan.stopAt(19).settleMs, 50);
  assert.equal(plan.stopAt(20), null);
});

test("repeat refuses excess travel and fractional positions", () => {
  assert.match(planIndexX({ ...table, availableTravel: 379.99, mode: "repeat", count: 20, pitch: 20 }).error, /exceeds/);
  assert.match(planIndexX({ ...table, mode: "repeat", count: 2.5, pitch: 20 }).error, /whole number/);
  assert.equal(planIndexX({ ...table, availableTravel: 0, mode: "repeat", count: 1, pitch: NaN }).travel, 0);
});

test("shuttle reverses only after a reload, without counting another move or settle at the same stop", () => {
  const plan = planIndexX({ ...table, mode: "shuttle", count: 3, pitch: 20, passes: 3, direction: -1, returnToStart: true });
  assert.equal(plan.count, 9);
  assert.equal(plan.finalPosition, 0);
  assert.equal(plan.settleMs, 300);
  const stops = Array.from({ length: plan.count }, (_, i) => plan.stopAt(i));
  assert.deepEqual(stops.map((x) => x.position), [0, -20, -40, -40, -20, 0, 0, -20, -40]);
  assert.deepEqual(stops.filter((x) => x.needsReload).map((x) => [x.pass, x.station, x.settleMs]), [[2, 3, 0], [3, 1, 0]]);
});

test("split marking covers the whole design, with overlap and a trimmed last slice", () => {
  const plan = planIndexX({ ...table, mode: "split", length: 310, slice: 100, overlap: 5, field: 175 });
  assert.equal(plan.count, 4);
  assert.deepEqual(plan.stopAt(0).slice, { from: 0, to: 100 });
  assert.deepEqual(plan.stopAt(1).slice, { from: 95, to: 195 });
  assert.deepEqual(plan.stopAt(3).slice, { from: 285, to: 310 });
  assert.match(planIndexX({ ...table, mode: "split", length: 1000, slice: 200, overlap: 5, field: 175 }).error, /galvo field/);
  assert.match(planIndexX({ ...table, mode: "split", length: 310, slice: 100, overlap: 100, field: 175 }).error, /overlap/);
});

test("a decimal split that ends exactly at the artwork edge does not add a stop", () => {
  const plan = planIndexX({ ...table, mode: "split", length: 0.7, slice: 0.3, overlap: 0.1, field: 1 });
  assert.equal(plan.count, 3);
  assert.ok(Math.abs(plan.stopAt(2).slice.to - 0.7) < 1e-12);
});
