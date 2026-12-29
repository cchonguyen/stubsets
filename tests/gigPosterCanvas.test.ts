import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LoggedEvent } from '../src/server/events/types.ts';
import { buildGigPosterModel, type GigPosterOptions } from '../src/services/gigPoster.ts';
import { drawGigPoster, posterDimensions, type CanvasImageLike } from '../src/services/gigPosterCanvas.ts';

const TODAY = '2026-12-29';

interface MockCanvasRecord {
  width: number;
  height: number;
  texts: string[];
  compositeOps: string[];
  drawImageCalls: number;
  canvas: HTMLCanvasElement;
}

function createMockCanvas(width = 0, height = 0): MockCanvasRecord {
  const texts: string[] = [];
  const compositeOps: string[] = [];
  let drawImageCalls = 0;
  let currentOp = 'source-over';

  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    get globalCompositeOperation() {
      return currentOp;
    },
    set globalCompositeOperation(v: string) {
      currentOp = v;
      compositeOps.push(v);
    },
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    measureText(s: string) {
      return { width: s.length * 10 };
    },
    fillText(s: string) {
      texts.push(String(s));
    },
    drawImage() {
      drawImageCalls += 1;
    },
    createImageData(w: number, h: number) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    getImageData(x: number, y: number, w: number, h: number) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData() {},
  };

  const record: MockCanvasRecord = {
    width,
    height,
    texts,
    compositeOps,
    get drawImageCalls() {
      return drawImageCalls;
    },
    canvas: {
      get width() {
        return record.width;
      },
      set width(v: number) {
        record.width = v;
      },
      get height() {
        return record.height;
      },
      set height(v: number) {
        record.height = v;
      },
      getContext() {
        return ctx;
      },
    } as unknown as HTMLCanvasElement,
  };
  return record;
}

function sampleEvents(): LoggedEvent[] {
  return [
    {
      id: 'ev-1',
      input: 'EDC 2026',
      name: 'EDC Las Vegas 2026',
      seriesBrand: 'EDC',
      startDate: '2026-05-16',
      endDate: '2026-05-18',
      venue: 'Las Vegas Motor Speedway',
      city: 'Las Vegas',
      region: 'NV',
      editionFormat: 'festival',
      logoKey: 'logos/edc-512.webp',
      logoWidth: 512,
      logoHeight: 200,
      logoTreatment: 'mono_dark',
      sources: {},
      details: { status: 'none', candidates: [], notes: [] },
      seen: [
        { key: 'porter robinson', name: 'Porter Robinson', from: 'you', role: 'headliner', favourite: true },
        { key: 'madeon', name: 'Madeon', from: 'you' },
      ],
      daysAttended: [],
      companions: ['Alex', 'Sam'],
      rating: 5,
      notes: 'Private note',
      ticketPrice: 450,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 'ev-2',
      input: 'Coachella 2026',
      name: 'Coachella 2026',
      seriesBrand: 'Coachella',
      startDate: '2026-04-12',
      venue: 'Empire Polo Club',
      city: 'Indio',
      region: 'CA',
      editionFormat: 'festival',
      logoKey: 'logos/coachella-512.webp',
      logoWidth: 512,
      logoHeight: 160,
      logoTreatment: 'full_color',
      sources: {},
      details: { status: 'none', candidates: [], notes: [] },
      seen: [{ key: 'porter robinson', name: 'Porter Robinson', from: 'you' }],
      daysAttended: [],
      companions: ['Alex'],
      rating: 4,
      createdAt: '2026-01-02T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
    },
  ];
}

function opts(overrides: Partial<GigPosterOptions> = {}): GigPosterOptions {
  return {
    template: 'swiss',
    ratio: '4:5',
    press: 'riso_classic',
    scope: { kind: 'year', year: 2026 },
    filter: 'all',
    highlightFavorites: true,
    proportionalScale: true,
    misregistrationPx: 2,
    showGrain: true,
    showPortrait: true,
    showLogos: true,
    shareSafe: true,
    ...overrides,
  };
}

test('posterDimensions returns exact 1080x1350 (4:5) and 1080x1920 (9:16)', () => {
  assert.deepEqual(posterDimensions('4:5'), { width: 1080, height: 1350 });
  assert.deepEqual(posterDimensions('9:16'), { width: 1080, height: 1920 });
});

test('draws exact dimensions and resets globalCompositeOperation to source-over on all 4 templates', async () => {
  const events = sampleEvents();
  for (const template of ['swiss', 'riso', 'tour', 'thermal'] as const) {
    for (const ratio of ['4:5', '9:16'] as const) {
      const model = buildGigPosterModel(events, opts({ template, ratio }), { today: TODAY });
      const rec = createMockCanvas();
      await drawGigPoster(rec.canvas, model, {
        createCanvas: (w, h) => createMockCanvas(w, h).canvas,
        loadImage: async () => null,
        ensureFonts: async () => {},
      });
      const expected = posterDimensions(ratio);
      assert.equal(rec.width, expected.width);
      assert.equal(rec.height, expected.height);
      assert.equal(rec.compositeOps[rec.compositeOps.length - 1], 'source-over');
      if (template === 'riso') {
        assert.ok(rec.compositeOps.includes('multiply'));
      }
    }
  }
});

test('full_color logo draws directly while mono_dark logo tints via offscreen source-in', async () => {
  const events = sampleEvents();
  const model = buildGigPosterModel(events, opts({ template: 'swiss', showGrain: false }), { today: TODAY });
  const main = createMockCanvas();
  const offscreens: MockCanvasRecord[] = [];
  const fakeImg: CanvasImageLike = { width: 512, height: 200, naturalWidth: 512, naturalHeight: 200 };

  await drawGigPoster(main.canvas, model, {
    createCanvas: (w, h) => {
      const o = createMockCanvas(w, h);
      offscreens.push(o);
      return o.canvas;
    },
    loadImage: async () => fakeImg,
    ensureFonts: async () => {},
  });

  // Two logos drawn on main canvas: one mono_dark (uses 1 offscreen with source-in) and one full_color (direct drawImage).
  assert.equal(main.drawImageCalls, 2);
  assert.equal(offscreens.length, 1);
  assert.ok(offscreens[0].compositeOps.includes('source-in'));
  assert.equal(offscreens[0].compositeOps[offscreens[0].compositeOps.length - 1], 'source-over');
});

test('gracefully falls back to typography when portrait or logo image loading fails', async () => {
  const events = sampleEvents();
  const model = buildGigPosterModel(events, opts({ template: 'riso' }), {
    today: TODAY,
    portraits: {
      portraits: {
        'porter robinson': {
          artistKey: 'porter robinson',
          status: 'ready',
          url96: '/portraits/p-96.webp',
          url256: '/portraits/p-256.webp',
          urlLg: '/portraits/p-640.webp',
        },
      },
      alterEgoOf: {},
      aliases: {},
    },
  });
  const rec = createMockCanvas();
  await drawGigPoster(rec.canvas, model, {
    createCanvas: (w, h) => createMockCanvas(w, h).canvas,
    loadImage: async () => null,
    ensureFonts: async () => {},
  });
  assert.ok(rec.texts.some((t) => t.includes('PORTER ROBINSON')));
});

test('shareSafe excludes personal keepsake text across all 4 templates while keepsake renders designated slots', async () => {
  const events = sampleEvents();
  for (const template of ['swiss', 'riso', 'tour', 'thermal'] as const) {
    const safeModel = buildGigPosterModel(events, opts({ template, shareSafe: true }), { today: TODAY });
    const safeRec = createMockCanvas();
    await drawGigPoster(safeRec.canvas, safeModel, {
      createCanvas: (w, h) => createMockCanvas(w, h).canvas,
      loadImage: async () => null,
      ensureFonts: async () => {},
    });
    const safeAll = safeRec.texts.join(' ');
    assert.equal(safeAll.includes('Alex'), false);
    assert.equal(safeAll.includes('TOP CREW'), false);
    assert.equal(safeAll.includes('AVG ★'), false);
    assert.equal(safeAll.includes('★5'), false);
    assert.equal(safeAll.includes('Private note'), false);
    assert.equal(safeAll.includes('450'), false);

    const keepModel = buildGigPosterModel(events, opts({ template, shareSafe: false }), { today: TODAY });
    const keepRec = createMockCanvas();
    await drawGigPoster(keepRec.canvas, keepModel, {
      createCanvas: (w, h) => createMockCanvas(w, h).canvas,
      loadImage: async () => null,
      ensureFonts: async () => {},
    });
    const keepAll = keepRec.texts.join(' ');
    if (template === 'swiss') {
      assert.ok(keepAll.includes('TOP CREW'));
      assert.ok(keepAll.includes('AVG ★ 4.5'));
    } else if (template === 'riso') {
      assert.ok(keepAll.includes('AVG ★ 4.5'));
      assert.equal(keepAll.includes('TOP CREW'), false);
    } else if (template === 'tour') {
      assert.ok(keepAll.includes('TOP CREW'));
      assert.ok(keepAll.includes('★5'));
    } else if (template === 'thermal') {
      assert.ok(keepAll.includes('CREW'));
      assert.ok(keepAll.includes('AVG ★ 4.5'));
    }
  }
});
