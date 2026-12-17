import assert from "node:assert/strict";
import { test } from "node:test";
import { cylinderProjection, projectContour } from "../src/lib/cylinderCorrection.ts";

test("stationary correction leaves the center line and compresses the outer corners", () => {
  const { project } = cylinderProjection(80, 330, "x");
  assert.deepEqual(project({ x: 0, y: 35 }), { x: 0, y: 35 });
  const corner = project({ x: 30, y: 35 });
  assert.ok(corner.x > 0 && corner.x < 30);
  assert.ok(corner.y > 0 && corner.y < 35);
  assert.deepEqual(project({ x: -30, y: 35 }), { x: -corner.x, y: corner.y });
});

test("switching the curved axis swaps the same centered projection", () => {
  const x = cylinderProjection(80, 330, "x").project({ x: 25, y: 40 });
  const y = cylinderProjection(80, 330, "y").project({ x: 40, y: 25 });
  assert.deepEqual(y, { x: x.y, y: x.x });
});

test("invisible arcs and missing measurements are rejected", () => {
  assert.equal(cylinderProjection(0, 330, "x"), null);
  assert.equal(cylinderProjection(80, Infinity, "x"), null);
  assert.equal(cylinderProjection(80, 0, "x"), null);
  const { limit, project } = cylinderProjection(80, 330, "x");
  assert.ok(limit > 0 && limit < Math.PI * 20);
  assert.ok(project({ x: limit, y: 0 }));
  assert.equal(project({ x: limit + 0.1, y: 0 }), null);
});

test("sparse edges are subdivided to preserve the bow in the corrected preview", () => {
  const contour = { pts: [{ x: -30, y: 35 }, { x: 30, y: 35 }], closed: false };
  const { project } = cylinderProjection(80, 330, "x");
  const warped = projectContour(contour, project);
  assert.equal(warped.closed, false);
  assert.ok(warped.pts.length > 2);
  assert.deepEqual(warped.pts[15], { x: 0, y: 35 });
  assert.equal(projectContour({ pts: [{ x: 0, y: 0 }, { x: 70, y: 0 }], closed: false }, project), null);
});
