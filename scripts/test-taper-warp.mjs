import test from "node:test";
import assert from "node:assert/strict";
import { projectContour } from "../src/lib/cylinderCorrection.ts";
import { taperSvg, taperWarp } from "../src/lib/taperWarp.ts";

const point = (x, y) => ({ x, y });
const rectangle = (width, height) => [{ pts: [point(0, 0), point(width, 0), point(width, height), point(0, height)], closed: true }];
const settings = { topDiameter: 90, bottomDiameter: 60, length: 100, offset: null, seam: 0, top: "top" };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} differs from ${expected}`);

test("straight cups preserve position, dimensions, and shape", () => {
  const paths = rectangle(125, 25);
  const result = taperWarp(paths, { ...settings, bottomDiameter: 90 });
  for (const p of paths[0].pts) assert.deepEqual(result.project(p), p);
  near(result.fromTop, 37.5);
  near(result.toBottom, 37.5);
});

test("warp preserves requested physical arc width at both ends and keeps an anchored center", () => {
  const result = taperWarp(rectangle(120, 100), settings);
  near(result.project(point(120, 0)).x - result.project(point(0, 0)).x, 120);
  near((result.project(point(120, 100)).x - result.project(point(0, 100)).x) * 60 / 90, 120);
  assert.deepEqual(result.project(point(60, 23)), point(60, 23));
  near(result.warped.maxX - result.warped.minX, 180);
  near(result.sweep, 120 / (Math.PI * 60) * 360);
  assert.equal(result.reference, 90);
});

test("object top and design offset follow the direction of the taper", () => {
  const art = rectangle(40, 140);
  const left = taperWarp(art, { ...settings, top: "left", offset: 20 });
  const right = taperWarp(art, { ...settings, top: "right", offset: 20 });
  const widening = taperWarp(art, { ...settings, top: "left", offset: 20, topDiameter: 60, bottomDiameter: 90 });
  assert.equal(left.around, "Y");
  assert.equal(left.fromTop, 20);
  assert.equal(left.toBottom, 40);
  near(left.project(point(0, 140)).y, right.project(point(40, 140)).y);
  assert.ok(left.project(point(0, 140)).y < left.project(point(40, 140)).y);
  assert.ok(widening.project(point(0, 140)).y > widening.project(point(40, 140)).y);
});

test("rejects out-of-band placement and distinguishes overlap from a reserved seam", () => {
  assert.match(taperWarp(rectangle(50, 90), { ...settings, offset: 12 }).error, /beyond/);
  assert.match(taperWarp(rectangle(50, 90), { ...settings, topDiameter: 0 }).error, /positive/);
  assert.match(taperWarp([], settings).error, /Select vector/);
  const nearWrap = rectangle(Math.PI * 60 * 0.99, 100);
  assert.equal(taperWarp(nearWrap, settings).fits, true);
  assert.equal(taperWarp(nearWrap, { ...settings, seam: 4 }).fits, false);
  assert.equal(taperWarp(rectangle(Math.PI * 60, 100), settings).fits, true);
  assert.ok(taperWarp(rectangle(190, 100), settings).clearance < 0);
});

test("SVG dimensions use reference millimeters and preserve outline closure without editing the source", () => {
  const src = rectangle(120, 100);
  const before = structuredClone(src);
  const result = taperWarp(src, settings);
  const mapped = projectContour(src[0], result.project);
  assert.ok(mapped.pts.length > src[0].pts.length);
  const svg = taperSvg([[mapped]], result.warped);
  assert.match(svg, /width="180.00000mm" height="100.00000mm"/);
  assert.match(svg, /<path d="M[^"]* Z"\/>/);
  assert.deepEqual(src, before);
});
