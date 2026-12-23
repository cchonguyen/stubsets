import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTooltipPlacement } from '../src/components/ui/Tooltip.tsx';

const viewport = { left: 0, right: 390, top: 0, bottom: 844 };

test('tooltip renders above and centered when there is room on all sides', () => {
  const placement = computeTooltipPlacement(
    { left: 175, right: 215, top: 200, bottom: 236 },
    { width: 120, height: 28 },
    viewport,
  );
  assert.deepEqual(placement, { side: 'top', shiftX: 0 });
});

test('tooltip flips below when a top header button has no room above', () => {
  const placement = computeTooltipPlacement(
    { left: 280, right: 316, top: 8, bottom: 44 },
    { width: 160, height: 28 },
    viewport,
  );
  assert.equal(placement.side, 'bottom');
  // Centered on 298 -> right edge would be 378, fits inside maxRight (382)
  assert.equal(placement.shiftX, 0);
});

test('tooltip flips below and shifts left when a top-right button would clip horizontally', () => {
  const placement = computeTooltipPlacement(
    { left: 320, right: 356, top: 8, bottom: 44 },
    { width: 180, height: 28 },
    viewport,
  );
  assert.equal(placement.side, 'bottom');
  // centerX = 338, rawRight = 428, maxRight = 382 -> shiftX = -46
  assert.equal(placement.shiftX, -46);
});

test('tooltip shifts right when a left-edge button would clip past the left edge', () => {
  const placement = computeTooltipPlacement(
    { left: 12, right: 48, top: 200, bottom: 236 },
    { width: 160, height: 28 },
    viewport,
  );
  assert.equal(placement.side, 'top');
  // centerX = 30, rawLeft = -50, minLeft = 8 -> shiftX = +58
  assert.equal(placement.shiftX, 58);
});

test('tooltip centers inside bounds when wider than the available container width', () => {
  const narrowModal = { left: 100, right: 260, top: 50, bottom: 400 };
  const placement = computeTooltipPlacement(
    { left: 210, right: 246, top: 60, bottom: 96 },
    { width: 200, height: 28 },
    narrowModal,
  );
  assert.equal(placement.side, 'bottom');
  // available center = 180, trigger center = 228 -> shiftX = -48
  assert.equal(placement.shiftX, -48);
});

test('tooltip flips below inside a scroll container sticky header even with room above in the viewport', () => {
  // Desktop table overflow-auto box starts at y=160 while the sticky header button sits at y=170..192.
  const scrollBox = { left: 40, right: 1200, top: 160, bottom: 720 };
  const placement = computeTooltipPlacement(
    { left: 780, right: 880, top: 170, bottom: 192 },
    { width: 170, height: 28 },
    scrollBox,
  );
  assert.equal(placement.side, 'bottom');
  assert.equal(placement.shiftX, 0);
});
