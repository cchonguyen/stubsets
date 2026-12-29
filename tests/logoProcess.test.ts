import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectLogoTreatmentRgba,
  extractMonoMarkRgba,
  removeSolidBackgroundRgba,
  sampleCornerColor,
  trimTransparentRgba,
} from '../src/services/logoProcess';
import { sortItems } from '../src/services/manageList';

function makeImage(w: number, h: number, fill: [number, number, number, number]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0];
    data[i + 1] = fill[1];
    data[i + 2] = fill[2];
    data[i + 3] = fill[3];
  }
  return data;
}

function setPx(data: Uint8ClampedArray, w: number, x: number, y: number, rgba: [number, number, number, number]) {
  const idx = (y * w + x) * 4;
  data[idx] = rgba[0];
  data[idx + 1] = rgba[1];
  data[idx + 2] = rgba[2];
  data[idx + 3] = rgba[3];
}

function alphaAt(data: Uint8ClampedArray, w: number, x: number, y: number): number {
  return data[(y * w + x) * 4 + 3];
}

test('removeSolidBackgroundRgba removes edge-connected backdrop while preserving enclosed interior islands', () => {
  // 5x5 white canvas with a 3x3 dark ring enclosing a white center pixel (2,2)
  const w = 5;
  const h = 5;
  const img = makeImage(w, h, [255, 255, 255, 255]);
  for (let y = 1; y <= 3; y++) {
    for (let x = 1; x <= 3; x++) {
      if (x === 2 && y === 2) continue;
      setPx(img, w, x, y, [20, 20, 20, 255]);
    }
  }
  assert.deepEqual(sampleCornerColor(img, w, h), [255, 255, 255]);

  const out = removeSolidBackgroundRgba(img, w, h, { tolerance: 30 });
  // Outer border removed
  assert.equal(alphaAt(out, w, 0, 0), 0);
  assert.equal(alphaAt(out, w, 4, 4), 0);
  // Dark ring preserved
  assert.equal(alphaAt(out, w, 1, 1), 255);
  // Enclosed white center island preserved (not edge-connected)
  assert.equal(alphaAt(out, w, 2, 2), 255);
});

test('extractMonoMarkRgba extracts white-on-black and black-on-white marks cleanly', () => {
  // 2x1: black bg pixel (0,0) + white mark pixel (1,0)
  const darkBg = makeImage(2, 1, [0, 0, 0, 255]);
  setPx(darkBg, 2, 1, 0, [255, 255, 255, 255]);
  const lightOut = extractMonoMarkRgba(darkBg, 2, 1, { mode: 'light_on_dark', strength: 30 });
  assert.equal(alphaAt(lightOut, 2, 0, 0), 0);
  assert.equal(alphaAt(lightOut, 2, 1, 0), 255);

  // 2x1: white bg pixel (0,0) + black mark pixel (1,0)
  const lightBg = makeImage(2, 1, [255, 255, 255, 255]);
  setPx(lightBg, 2, 1, 0, [0, 0, 0, 255]);
  const darkOut = extractMonoMarkRgba(lightBg, 2, 1, { mode: 'dark_on_light', strength: 30 });
  assert.equal(alphaAt(darkOut, 2, 0, 0), 0);
  assert.equal(alphaAt(darkOut, 2, 1, 0), 255);
});

test('trimTransparentRgba computes tight bounding box with margin padding', () => {
  const w = 10;
  const h = 10;
  const img = makeImage(w, h, [0, 0, 0, 0]);
  setPx(img, w, 4, 5, [255, 255, 255, 255]);
  setPx(img, w, 6, 5, [255, 255, 255, 255]);
  assert.deepEqual(trimTransparentRgba(img, w, h, 8, 1), { x: 3, y: 4, width: 5, height: 3 });
});

test('sortItems supports secondaryCount for Brands Most editions sort', () => {
  const items = [
    { id: 'a', name: 'Alpha', count: 5, secondaryCount: 3 },
    { id: 'b', name: 'Beta', count: 2, secondaryCount: 12 },
    { id: 'c', name: 'Gamma', count: 3, secondaryCount: 12 },
  ];
  const byEditions = sortItems(items, 'secondaryCount');
  assert.deepEqual(byEditions.map((i) => i.id), ['c', 'b', 'a']);
  const bySeries = sortItems(items, 'count');
  assert.deepEqual(bySeries.map((i) => i.id), ['a', 'c', 'b']);
});

test('detectLogoTreatmentRgba auto-detects transparent white, black, and colorful logos', () => {
  // Transparent canvas with white mark -> mono_light
  const whiteMono = makeImage(4, 4, [0, 0, 0, 0]);
  setPx(whiteMono, 4, 1, 1, [250, 250, 250, 255]);
  setPx(whiteMono, 4, 2, 1, [245, 245, 248, 255]);
  assert.equal(detectLogoTreatmentRgba(whiteMono, 4, 4), 'mono_light');

  // Transparent canvas with black mark -> mono_dark
  const blackMono = makeImage(4, 4, [0, 0, 0, 0]);
  setPx(blackMono, 4, 1, 1, [15, 15, 15, 255]);
  setPx(blackMono, 4, 2, 1, [25, 25, 25, 255]);
  assert.equal(detectLogoTreatmentRgba(blackMono, 4, 4), 'mono_dark');

  // Transparent canvas with colorful mark -> full_color
  const colorful = makeImage(4, 4, [0, 0, 0, 0]);
  setPx(colorful, 4, 1, 1, [240, 40, 120, 255]);
  setPx(colorful, 4, 2, 1, [40, 180, 250, 255]);
  assert.equal(detectLogoTreatmentRgba(colorful, 4, 4), 'full_color');

  // Fully opaque white box (no transparency) -> stays full_color
  const opaqueBox = makeImage(4, 4, [255, 255, 255, 255]);
  assert.equal(detectLogoTreatmentRgba(opaqueBox, 4, 4), 'full_color');
});
