import test from 'node:test';
import assert from 'node:assert/strict';
import { POSTER_PRESSES } from '../src/services/gigPoster';
import { ARTIST_POSTER_THEMES } from '../src/services/artistPoster';
import { renderArtistPosterCanvas, type ArtistPosterRenderInput } from '../src/services/artistPosterCanvas';

interface RecordedCall {
  op: string;
  args: unknown[];
}

function makeFakeCanvasFactory(calls: RecordedCall[]) {
  return (width: number, height: number) => {
    const grad = { addColorStop: () => {} };
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      globalAlpha: 1,
      shadowColor: '',
      shadowBlur: 0,
      shadowOffsetY: 0,
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      closePath: () => {},
      rect: () => {},
      arc: () => {},
      clip: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      fill: () => {},
      translate: () => {},
      rotate: () => {},
      setLineDash: () => {},
      createLinearGradient: () => grad,
      fillRect: (...args: unknown[]) => calls.push({ op: 'fillRect', args }),
      strokeRect: (...args: unknown[]) => calls.push({ op: 'strokeRect', args }),
      fillText: (text: string, ...rest: unknown[]) => calls.push({ op: 'fillText', args: [text, ...rest] }),
      strokeText: (text: string, ...rest: unknown[]) => calls.push({ op: 'strokeText', args: [text, ...rest] }),
      drawImage: (...args: unknown[]) => calls.push({ op: 'drawImage', args }),
      measureText: (text: string) => ({ width: text.length * 10 }),
    };
    return {
      width,
      height,
      getContext: () => ctx,
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['png'], { type: 'image/png' })),
    } as unknown as HTMLCanvasElement;
  };
}

const sampleTiles = (n: number): ArtistPosterRenderInput['tiles'] =>
  Array.from({ length: n }, (_, i) => ({
    rank: i + 1,
    name: `Artist ${i + 1}`,
    times: Math.max(1, 15 - i),
    subtitle: i === 0 ? '2016–2026' : undefined,
    genre: i === 0 ? 'Electronic' : undefined,
    imageUrl: i % 2 === 0 ? `https://example.com/p/${i}.webp` : undefined,
    initials: `A${i + 1}`,
    hue: (i * 37) % 360,
  }));

test('renderArtistPosterCanvas renders all 5 themes with plain rank numbers and no ORDER chip', async () => {
  for (const theme of ARTIST_POSTER_THEMES) {
    const calls: RecordedCall[] = [];
    const canvas = await renderArtistPosterCanvas(
      {
        theme: theme.id,
        press: POSTER_PRESSES[0],
        sort: 'first',
        genreLabel: 'Electronic',
        searchQuery: 'art',
        totalMatching: 15,
        yearSpan: '2016–2026',
        tiles: sampleTiles(13),
      },
      {
        createCanvas: makeFakeCanvasFactory(calls),
        loadImage: async () => ({ width: 640, height: 640, naturalWidth: 640, naturalHeight: 640 }),
        ensureFonts: async () => {},
      },
    );
    assert.equal(canvas.width, 1200, theme.id);
    assert.ok(canvas.height > 400, theme.id);

    const texts = calls
      .filter((c) => c.op === 'fillText' || c.op === 'strokeText')
      .map((c) => String(c.args[0]));
    assert.ok(texts.includes('1'), `${theme.id}: plain rank 1 missing`);
    assert.ok(!texts.includes('#1'), `${theme.id}: unexpected #1`);
    assert.ok(!texts.includes('01'), `${theme.id}: unexpected leading zero 01`);
    assert.ok(!texts.some((t) => t.startsWith('ORDER:')), `${theme.id}: redundant ORDER chip drawn`);
    assert.ok(!texts.some((t) => t.startsWith('GENRE:')), `${theme.id}: redundant GENRE chip drawn`);
    assert.ok(texts.some((t) => t.toUpperCase().includes('ELECTRONIC')), `${theme.id}: genre name missing from header`);
    assert.ok(texts.some((t) => t.includes('SEARCH:')), `${theme.id}: SEARCH chip missing`);
    assert.ok(calls.some((c) => c.op === 'drawImage'), `${theme.id}: should draw full-color portraits`);
  }
});

test('renderArtistPosterCanvas handles all 5 presses and monogram fallbacks', async () => {
  for (const press of POSTER_PRESSES) {
    const calls: RecordedCall[] = [];
    await renderArtistPosterCanvas(
      {
        theme: 'editorial',
        press,
        sort: 'most',
        totalMatching: 2,
        tiles: sampleTiles(2).map((t) => ({ ...t, imageUrl: undefined })),
      },
      {
        createCanvas: makeFakeCanvasFactory(calls),
        loadImage: async () => null,
        ensureFonts: async () => {},
      },
    );
    assert.ok(!calls.some((c) => c.op === 'drawImage'));
    const texts = calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    assert.ok(texts.includes('A1'), press.id);
    assert.ok(texts.includes('15×'), press.id);
  }
});
