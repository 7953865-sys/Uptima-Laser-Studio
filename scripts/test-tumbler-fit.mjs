import assert from "node:assert/strict";
import { test } from "node:test";
import { artworkOnTumbler, tumblerBand, tumblerFit } from "../src/lib/tumblerFit.ts";

test("a full wrap is the circumference and a 90° design has one quarter of it", () => {
  const full = tumblerBand(80, 79.375, 360);
  const front = tumblerBand(80, 79.375, 90);
  assert.equal(full.wrap, Math.PI * 80);
  assert.equal(front.wrap, full.wrap / 4);
  assert.equal(front.axialLength, 79.375);
});

test("missing, invalid, and multi-revolution measurements have no band", () => {
  for (const args of [[0, 80, 90], [80, 0, 90], [80, 80, 0], [80, 80, 361], [Infinity, 80, 90], [80, NaN, 90]]) {
    assert.equal(tumblerBand(...args), null);
  }
});

test("flat artwork and PiLight rotary artwork use the correct wrap axis", () => {
  const band = tumblerBand(80, 79.375, 90);
  const dimensions = { width: 75, height: 60 };
  assert.equal(tumblerFit(band, artworkOnTumbler(dimensions, true)), 1);
  assert.equal(tumblerFit(band, artworkOnTumbler(dimensions, false)), band.wrap / 75);
});

test("fit shrinks by the tighter axis, never enlarges, and declines a zero-width selection", () => {
  const band = { wrap: 60, axialLength: 80 };
  assert.equal(tumblerFit(band, { wrap: 60, axialLength: 80 }), 1);
  assert.equal(tumblerFit(band, { wrap: 20, axialLength: 40 }), 1);
  assert.equal(tumblerFit(band, { wrap: 120, axialLength: 100 }), 0.5);
  assert.equal(tumblerFit(band, { wrap: 60, axialLength: 160 }), 0.5);
  assert.equal(tumblerFit(band, { wrap: 0, axialLength: 160 }), null);
});
