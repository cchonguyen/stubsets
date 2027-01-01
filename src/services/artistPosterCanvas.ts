// Deterministic HTML5 Canvas 2D PNG exporter for Explore > Artists > Photos poster studio.
// Zero DOM-screenshot libraries. Follows the injectable-deps pattern of gigPosterCanvas.ts.

import type { ArtistSort } from './artists';
import type { PosterPress } from './gigPoster';
import { loadCorsImage, type CanvasImageLike } from './gigPosterCanvas';
import { placeTiles } from './rankingTiles';
import {
  artistPosterCount,
  artistPosterFileName,
  artistPosterHeaderChips,
  contrastInk,
  sortHeadingLabel,
  type ArtistPosterThemeId,
} from './artistPoster';

export interface ArtistPosterTileInput {
  /** 1-based rank (plain numeral, no '#', no leading '0'). */
  rank: number;
  name: string;
  times: number;
  subtitle?: string;
  genre?: string;
  imageUrl?: string;
  initials: string;
  hue: number;
}

export interface ArtistPosterRenderInput {
  theme: ArtistPosterThemeId;
  press: PosterPress;
  sort: ArtistSort;
  genreLabel?: string;
  searchQuery?: string;
  totalMatching: number;
  yearSpan?: string;
  tiles: ArtistPosterTileInput[];
}

export interface ArtistPosterCanvasDeps {
  createCanvas?: (width: number, height: number) => HTMLCanvasElement;
  loadImage?: (url: string, timeoutMs?: number) => Promise<CanvasImageLike | null>;
  ensureFonts?: (theme: ArtistPosterThemeId) => Promise<void>;
}

const FONT_POSTER = "'Anton', Impact, sans-serif";
const FONT_SERIF = "'Newsreader', Georgia, serif";
const FONT_BRUTAL = "'Rubik Mono One', 'Plus Jakarta Sans', Impact, sans-serif";
const FONT_SANS = "'Plus Jakarta Sans', system-ui, sans-serif";
const FONT_MONO = "'JetBrains Mono', 'Courier Prime', ui-monospace, monospace";

const POSTER_WIDTH = 1200;

function defaultCreateCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

async function defaultEnsureFonts(theme: ArtistPosterThemeId): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const loads: Array<Promise<unknown>> = [
    document.fonts.ready,
    document.fonts.load(`400 72px ${FONT_POSTER}`),
    document.fonts.load(`700 32px ${FONT_SANS}`),
    document.fonts.load(`600 24px ${FONT_MONO}`),
  ];
  if (theme === 'editorial' || theme === 'swiss' || theme === 'zine') {
    loads.push(document.fonts.load(`italic 400 40px ${FONT_SERIF}`));
  }
  if (theme === 'club' || theme === 'swiss') {
    loads.push(document.fonts.load(`400 48px ${FONT_BRUTAL}`));
  }
  await Promise.allSettled(loads);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawPaperGrain(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const rand = mulberry32(8842027);
  const count = Math.min(4500, Math.floor((w * h) / 420));
  ctx.save();
  for (let i = 0; i < count; i++) {
    const x = rand() * w;
    const y = rand() * h;
    ctx.fillStyle = rand() > 0.5 ? (isDark ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.035)') : 'rgba(0,0,0,0.045)';
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.restore();
}

function drawHalftoneDots(ctx: CanvasRenderingContext2D, w: number, h: number, color: string) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.06;
  for (let y = 12; y < h; y += 16) {
    for (let x = 12; x < w; x += 16) {
      ctx.beginPath();
      ctx.arc(x, y, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawBarcode(ctx: CanvasRenderingContext2D, x: number, y: number, h: number, color: string) {
  const widths = [3, 1, 2, 1, 4, 2, 1, 3, 2, 1, 2, 4, 1, 2, 1, 3, 1, 2, 2, 1, 4, 1, 2];
  ctx.save();
  ctx.fillStyle = color;
  let cx = x;
  for (let i = 0; i < widths.length; i++) {
    const bw = widths[i] * 2.2;
    if (i % 2 === 0) ctx.fillRect(cx, y, bw, h);
    cx += bw + 2.2;
  }
  ctx.restore();
}

// Cover-crop portrait with vertical focus at 22% so faces stay framed cleanly.
function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageLike,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(dw / iw, dh / ih);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx = (iw - sw) * 0.5;
  const sy = (ih - sh) * 0.22;
  ctx.drawImage(img as CanvasImageSource, sx, sy, sw, sh, dx, dy, dw, dh);
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width <= maxWidth || !line) {
      line = test;
    } else {
      lines.push(line);
      line = w;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

function drawFilterChips(
  ctx: CanvasRenderingContext2D,
  chips: Array<{ k: 'GENRE' | 'SEARCH'; v: string }>,
  x: number,
  y: number,
  maxRight: number,
  press: PosterPress,
  onSpot = false,
  alignRight = false,
): number {
  if (!chips.length) return y;
  ctx.save();
  ctx.font = `600 14px ${FONT_MONO}`;
  ctx.textBaseline = 'middle';
  const h = 30;
  const padX = 10;
  const gap = 8;
  const measured = chips.map((c) => {
    const label = `${c.k}: ${c.v.toUpperCase()}`;
    return { label, w: ctx.measureText(label).width + padX * 2 };
  });
  const totalW = measured.reduce((s, m) => s + m.w, 0) + gap * (measured.length - 1);
  let cx = alignRight ? Math.max(x, maxRight - totalW) : x;
  let cy = y;
  const bg = onSpot ? 'rgba(0,0,0,0.16)' : press.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
  const fg = onSpot ? contrastInk(press.spot1) : press.ink;
  const bd = onSpot ? 'rgba(0,0,0,0.28)' : press.isDark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.24)';
  for (const m of measured) {
    if (cx + m.w > maxRight && cx > x) {
      cx = x;
      cy += h + 6;
    }
    ctx.fillStyle = bg;
    ctx.fillRect(cx, cy, m.w, h);
    ctx.strokeStyle = bd;
    ctx.lineWidth = 1;
    ctx.strokeRect(cx + 0.5, cy + 0.5, m.w - 1, h - 1);
    ctx.fillStyle = fg;
    ctx.fillText(m.label, cx + padX, cy + h / 2 + 1);
    cx += m.w + gap;
  }
  ctx.restore();
  return cy + h;
}

interface DrawTileOpts {
  size: 'hero' | 'lg' | 'md' | 'sm';
  accentRule?: boolean;
  showMeta?: boolean;
  titleFont?: 'poster' | 'brutal';
  ghostRank?: boolean;
}

function drawTile(
  ctx: CanvasRenderingContext2D,
  tile: ArtistPosterTileInput,
  img: CanvasImageLike | null,
  x: number,
  y: number,
  w: number,
  h: number,
  press: PosterPress,
  opts: DrawTileOpts,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  // Base image or monogram fallback
  if (img) {
    drawCoverImage(ctx, img, x, y, w, h);
  } else {
    ctx.fillStyle = `hsl(${tile.hue} 42% 28%)`;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    const initSize = opts.size === 'hero' ? 140 : opts.size === 'lg' ? 88 : opts.size === 'md' ? 60 : 40;
    ctx.font = `400 ${initSize}px ${FONT_POSTER}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tile.initials, x + w / 2, y + h / 2 - 6);
    ctx.textAlign = 'left';
  }

  // Optional ghosted outlined rank numeral on Editorial hero
  if (opts.ghostRank) {
    ctx.save();
    ctx.font = `400 ${Math.round(h * 0.56)}px ${FONT_POSTER}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(255,255,255,0.34)';
    ctx.lineWidth = 3;
    ctx.strokeText(String(tile.rank), x + w - 28, y + h * 0.48);
    ctx.restore();
  }

  // Editorial scrim at bottom
  const scrimH = h * (opts.size === 'hero' ? 0.62 : 0.68);
  const scrim = ctx.createLinearGradient(0, y + h - scrimH, 0, y + h);
  scrim.addColorStop(0, 'rgba(6,6,10,0)');
  scrim.addColorStop(0.38, 'rgba(6,6,10,0.22)');
  scrim.addColorStop(0.7, 'rgba(6,6,10,0.7)');
  scrim.addColorStop(1, 'rgba(6,6,10,0.94)');
  ctx.fillStyle = scrim;
  ctx.fillRect(x, y + h - scrimH, w, scrimH);

  // Flush top-left rank tab (PLAIN numeral: no '#', no leading '0')
  const rankFontSize = opts.size === 'hero' ? 22 : opts.size === 'lg' ? 18 : 14;
  const rankPadX = opts.size === 'hero' ? 16 : opts.size === 'lg' ? 12 : 8;
  const rankH = opts.size === 'hero' ? 40 : opts.size === 'lg' ? 32 : 24;
  const rankStr = String(tile.rank);
  ctx.font = opts.titleFont === 'brutal' ? `400 ${rankFontSize - 2}px ${FONT_BRUTAL}` : `400 ${rankFontSize}px ${FONT_POSTER}`;
  const rankW = Math.max(rankH, ctx.measureText(rankStr).width + rankPadX * 2);
  ctx.fillStyle = '#0a0a0e';
  ctx.fillRect(x, y, rankW, rankH);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(rankStr, x + rankW / 2, y + rankH / 2 + 1);

  // Flush top-right times-seen tab
  const cntFontSize = opts.size === 'hero' ? 30 : opts.size === 'lg' ? 22 : 16;
  const cntPadX = opts.size === 'hero' ? 18 : opts.size === 'lg' ? 14 : 9;
  const cntH = opts.size === 'hero' ? 46 : opts.size === 'lg' ? 34 : 26;
  const cntStr = `${tile.times}×`;
  ctx.font = `400 ${cntFontSize}px ${FONT_POSTER}`;
  const cntW = ctx.measureText(cntStr).width + cntPadX * 2;
  ctx.fillStyle = press.spot2;
  ctx.fillRect(x + w - cntW, y, cntW, cntH);
  ctx.fillStyle = contrastInk(press.spot2);
  ctx.fillText(cntStr, x + w - cntW / 2, y + cntH / 2 + 1);
  ctx.textAlign = 'left';

  // Bottom artist name over editorial scrim
  const pad = opts.size === 'hero' ? 28 : opts.size === 'lg' ? 18 : opts.size === 'md' ? 14 : 10;
  const nameSize =
    opts.size === 'hero'
      ? opts.titleFont === 'brutal'
        ? 54
        : 76
      : opts.size === 'lg'
        ? opts.titleFont === 'brutal'
          ? 28
          : 40
        : opts.size === 'md'
          ? opts.titleFont === 'brutal'
            ? 20
            : 26
          : 18;
  const useBrutal = opts.titleFont === 'brutal' && opts.size !== 'sm';
  ctx.font = useBrutal ? `400 ${nameSize}px ${FONT_BRUTAL}` : `400 ${nameSize}px ${FONT_POSTER}`;
  const textMaxW = w - pad * 2;
  const displayName = tile.name.toUpperCase();
  const lines = wrapLines(ctx, displayName, textMaxW, 2);
  const lineH = Math.round(nameSize * 0.94);

  let bottomY = y + h - pad;
  if (opts.showMeta && (tile.subtitle || tile.genre)) {
    const meta = [tile.subtitle, tile.genre].filter(Boolean).join(' · ').toUpperCase();
    ctx.save();
    ctx.font = `600 13px ${FONT_MONO}`;
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.fillText(meta, x + pad, bottomY);
    ctx.restore();
    bottomY -= 24;
  }

  ctx.save();
  ctx.font = useBrutal ? `400 ${nameSize}px ${FONT_BRUTAL}` : `400 ${nameSize}px ${FONT_POSTER}`;
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,0.9)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 2;
  for (let i = lines.length - 1; i >= 0; i--) {
    ctx.fillText(lines[i], x + pad, bottomY);
    bottomY -= lineH;
  }
  ctx.restore();

  if (opts.accentRule) {
    ctx.fillStyle = press.spot2;
    ctx.fillRect(x + pad, bottomY - 10, 56, 6);
  }

  ctx.restore();
}

function estimateHeight(input: ArtistPosterRenderInput): number {
  const n = artistPosterCount(input.theme, input.tiles.length);
  if (input.theme === 'swiss') {
    const cell = Math.floor((POSTER_WIDTH - 96 - 15) / 6);
    const rows = n <= 2 ? 2 : n <= 8 ? 3 : 4;
    return 96 + rows * cell + (rows - 1) * 3;
  }
  if (input.theme === 'riso') {
    const layout = placeTiles(n, 6);
    const innerW = POSTER_WIDTH - 56 - 96;
    const cell = Math.floor((innerW - 10) / 6);
    return 54 + 190 + layout.rows * cell + Math.max(0, layout.rows - 1) * 2 + 88;
  }
  if (input.theme === 'zine') {
    const topH = 440;
    const stripRows = n > 2 ? Math.ceil((n - 2) / 5) : 0;
    const stripH = stripRows ? stripRows * 220 + 64 : 0;
    return 240 + topH + stripH + 84;
  }
  // editorial & club pyramid
  let h = input.theme === 'club' ? 210 : 240;
  if (n >= 1) h += (input.theme === 'club' ? 42 : 0) + 460 + 16;
  if (n > 1) h += (input.theme === 'club' ? 42 : 0) + 390 + 16;
  if (n > 3) h += (input.theme === 'club' ? 42 : 0) + 260 + 14;
  if (n > 7) h += 180 + 16;
  return h + 84;
}

/** Draws the artist poster onto a deterministic Canvas 2D surface. */
export async function renderArtistPosterCanvas(
  input: ArtistPosterRenderInput,
  deps: ArtistPosterCanvasDeps = {},
): Promise<HTMLCanvasElement> {
  const createCanvas = deps.createCanvas ?? defaultCreateCanvas;
  const loadImage = deps.loadImage ?? loadCorsImage;
  const ensureFonts = deps.ensureFonts ?? defaultEnsureFonts;
  await ensureFonts(input.theme);

  const count = artistPosterCount(input.theme, input.tiles.length);
  const shown = input.tiles.slice(0, count);
  const loaded = await Promise.all(shown.map((t) => (t.imageUrl ? loadImage(t.imageUrl, 4500) : Promise.resolve(null))));

  const W = POSTER_WIDTH;
  const H = estimateHeight({ ...input, tiles: shown });
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  const press = input.press;
  const sortLabel = sortHeadingLabel(input.sort);
  const chips = artistPosterHeaderChips({ genreLabel: input.genreLabel, q: input.searchQuery });
  const rule = press.isDark ? 'rgba(255,255,255,0.22)' : press.ink;

  // Base fill
  ctx.fillStyle = press.paper;
  ctx.fillRect(0, 0, W, H);
  drawPaperGrain(ctx, W, H, press.isDark);

  if (input.theme === 'swiss') {
    const pad = 48;
    const gap = 3;
    const gridInk = press.isDark ? '#f4f4f6' : press.ink;
    const innerW = W - pad * 2;
    const cell = Math.floor((innerW - gap * 5) / 6);
    const gridW = cell * 6 + gap * 5;
    const gx = Math.floor((W - gridW) / 2);
    const gy = pad;
    const rows = shown.length <= 2 ? 2 : shown.length <= 8 ? 3 : 4;
    const gridH = rows * cell + (rows - 1) * gap;

    ctx.strokeStyle = gridInk;
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, W - 4, H - 4);
    ctx.fillStyle = gridInk;
    ctx.fillRect(gx - gap, gy - gap, gridW + gap * 2, gridH + gap * 2);

    // 2x2 Title Cell
    const tw = cell * 2 + gap;
    ctx.fillStyle = press.spot1;
    ctx.fillRect(gx, gy, tw, tw);
    const onSpot = contrastInk(press.spot1);
    ctx.fillStyle = onSpot;
    ctx.font = `600 13px ${FONT_MONO}`;
    ctx.textBaseline = 'top';
    ctx.fillText('STUBSETS', gx + 24, gy + 24);
    ctx.textAlign = 'right';
    ctx.fillText(`TOP ${shown.length}`, gx + tw - 24, gy + 24);
    ctx.textAlign = 'left';

    ctx.font = `400 50px ${FONT_BRUTAL}`;
    const tLines = wrapLines(ctx, sortLabel.toUpperCase(), tw - 48, 2);
    let ty = gy + 110;
    for (const line of tLines) {
      ctx.fillText(line, gx + 24, ty);
      ty += 48;
    }
    if (input.genreLabel) {
      ctx.font = `italic 400 32px ${FONT_SERIF}`;
      ctx.fillText(input.genreLabel, gx + 24, ty + 12);
    }
    drawFilterChips(ctx, chips, gx + 24, gy + tw - 62, gx + tw - 24, press, true);

    if (shown[0]) drawTile(ctx, shown[0], loaded[0], gx + tw + gap, gy, tw, tw, press, { size: 'lg', showMeta: true, accentRule: true });
    if (shown[1]) drawTile(ctx, shown[1], loaded[1], gx + (tw + gap) * 2, gy, tw, tw, press, { size: 'lg', showMeta: true });
    for (let i = 2; i < shown.length; i++) {
      const idx = i - 2;
      const col = idx < 6 ? idx : idx - 6;
      const row = idx < 6 ? 2 : 3;
      drawTile(ctx, shown[i], loaded[i], gx + col * (cell + gap), gy + row * (cell + gap), cell, cell, press, { size: 'sm' });
    }
    if (shown.length >= 10) {
      const bx = gx + 4 * (cell + gap);
      const by = gy + 3 * (cell + gap);
      const bw = cell * 2 + gap;
      ctx.fillStyle = press.paper;
      ctx.fillRect(bx, by, bw, cell);
      ctx.fillStyle = press.spot2;
      ctx.font = `600 12px ${FONT_MONO}`;
      ctx.fillText('ARCHIVE PROOF', bx + 18, by + 20);
      ctx.fillStyle = press.ink;
      ctx.font = `400 40px ${FONT_POSTER}`;
      ctx.fillText(`${input.totalMatching} ACTS`, bx + 18, by + 48);
      ctx.fillStyle = press.inkMuted;
      ctx.font = `500 12px ${FONT_MONO}`;
      ctx.fillText('STUBSETS.COM', bx + 18, by + cell - 26);
      drawBarcode(ctx, bx + bw - 140, by + cell - 46, 30, press.ink);
    }
    return canvas;
  }

  if (input.theme === 'riso') {
    const tickerH = 52;
    ctx.fillStyle = press.spot1;
    ctx.fillRect(0, 0, W, tickerH);
    ctx.fillStyle = contrastInk(press.spot1);
    ctx.font = `600 15px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    const tickerParts = [`◆ ${sortLabel.toUpperCase()}`];
    if (input.genreLabel) tickerParts.push(input.genreLabel.toUpperCase());
    if (input.searchQuery?.trim()) tickerParts.push(`“${input.searchQuery.trim().toUpperCase()}”`);
    ctx.fillText(tickerParts.join(' // '), 28, tickerH / 2 + 1);
    ctx.textAlign = 'right';
    ctx.fillText(`ED. ${shown.length}/${input.totalMatching}`, W - 28, tickerH / 2 + 1);
    ctx.textAlign = 'left';

    // Left spine
    const spineW = 56;
    ctx.strokeStyle = rule;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(spineW, tickerH);
    ctx.lineTo(spineW, H);
    ctx.stroke();
    ctx.save();
    ctx.translate(spineW / 2, tickerH + 170);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = press.inkMuted;
    ctx.font = `500 13px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`STUBSETS // ${sortLabel.toUpperCase()}`, 0, 0);
    ctx.restore();
    ctx.fillStyle = press.spot2;
    ctx.fillRect(spineW / 2 - 7, H / 2, 14, 14);

    // Main area
    const mx = spineW + 48;
    const mw = W - spineW - 96;
    let cy = tickerH + 40;
    ctx.fillStyle = press.ink;
    ctx.font = `400 72px ${FONT_POSTER}`;
    ctx.textBaseline = 'top';
    ctx.fillText(sortLabel.toUpperCase(), mx, cy);
    const titleW = ctx.measureText(sortLabel.toUpperCase()).width;
    ctx.fillStyle = press.spot2;
    ctx.fillText('.', mx + titleW + 2, cy);
    ctx.textAlign = 'right';
    ctx.fillStyle = press.inkMuted;
    ctx.font = `500 12px ${FONT_MONO}`;
    ctx.fillText('PRINT RUN', mx + mw, cy + 6);
    ctx.fillStyle = press.spot2;
    ctx.font = `400 44px ${FONT_POSTER}`;
    ctx.fillText(`TOP ${shown.length}`, mx + mw, cy + 26);
    ctx.textAlign = 'left';

    cy += 82;
    if (chips.length) {
      cy = drawFilterChips(ctx, chips, mx, cy, mx + mw, press) + 18;
    } else {
      cy += 10;
    }

    ctx.strokeStyle = rule;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(mx, cy);
    ctx.lineTo(mx + mw, cy);
    ctx.stroke();
    cy += 24;

    const layout = placeTiles(shown.length, 6);
    const gap = 2;
    const cell = Math.floor((mw - gap * 5) / 6);
    const gridW = cell * 6 + gap * 5;
    const gridH = layout.rows * cell + Math.max(0, layout.rows - 1) * gap;
    ctx.fillStyle = rule;
    ctx.fillRect(mx - gap, cy - gap, gridW + gap * 2, gridH + gap * 2);
    for (const p of layout.tiles) {
      const sz = p.span >= 3 ? 'hero' : p.span === 2 ? 'lg' : 'sm';
      drawTile(
        ctx,
        shown[p.index],
        loaded[p.index],
        mx + (p.col - 1) * (cell + gap),
        cy + (p.row - 1) * (cell + gap),
        p.span * cell + (p.span - 1) * gap,
        p.span * cell + (p.span - 1) * gap,
        press,
        { size: sz, showMeta: p.index === 0, accentRule: p.index === 0 },
      );
    }

    const fy = cy + gridH + 28;
    ctx.fillStyle = press.inkMuted;
    ctx.font = `500 13px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    ctx.fillText('⊕ RISOGRAPH PROOF · STUBSETS.COM', mx, fy + 16);
    drawBarcode(ctx, mx + mw - 140, fy, 32, press.ink);
    return canvas;
  }

  if (input.theme === 'zine') {
    drawHalftoneDots(ctx, W, H, press.ink);
    // Giant outlined watermark
    ctx.save();
    ctx.font = `400 180px ${FONT_POSTER}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.strokeStyle = press.ink;
    ctx.globalAlpha = 0.14;
    ctx.lineWidth = 2;
    ctx.strokeText(sortLabel.toUpperCase(), W / 2, 16);
    ctx.restore();

    const pad = 56;
    const iw = W - pad * 2;
    let cy = 54;
    ctx.fillStyle = press.spot2;
    const badgeText = `ZINE EDITION · TOP ${shown.length}`;
    ctx.font = `600 13px ${FONT_MONO}`;
    const bw = ctx.measureText(badgeText).width + 24;
    ctx.fillRect(pad, cy, bw, 28);
    ctx.fillStyle = contrastInk(press.spot2);
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeText, pad + 12, cy + 15);
    cy += 42;

    ctx.fillStyle = press.ink;
    ctx.font = `400 74px ${FONT_POSTER}`;
    ctx.textBaseline = 'top';
    ctx.fillText(sortLabel.toUpperCase(), pad, cy);
    if (input.genreLabel) {
      const tw = ctx.measureText(sortLabel.toUpperCase()).width;
      ctx.fillStyle = press.spot1;
      ctx.font = `italic 400 46px ${FONT_SERIF}`;
      ctx.fillText(input.genreLabel, pad + tw + 18, cy + 20);
    }
    cy += 84;
    if (chips.length) cy = drawFilterChips(ctx, chips, pad, cy, pad + iw, press) + 28;
    else cy += 24;

    const matBg = press.isDark ? '#f4efe6' : '#131117';
    const gap = 28;
    const leftW = Math.floor((iw - gap) * 0.56);
    const rightW = iw - gap - leftW;
    if (shown[0]) {
      ctx.fillStyle = press.spot2;
      ctx.fillRect(pad + 10, cy + 10, leftW, 420);
      ctx.fillStyle = matBg;
      ctx.fillRect(pad, cy, leftW, 420);
      drawTile(ctx, shown[0], loaded[0], pad + 10, cy + 10, leftW - 20, 400, press, { size: 'hero', showMeta: true, accentRule: true });
    }
    if (shown[1]) {
      const rx = pad + leftW + gap;
      const ry = cy + 36;
      ctx.fillStyle = press.spot1;
      ctx.fillRect(rx + 10, ry + 10, rightW, 384);
      ctx.fillStyle = matBg;
      ctx.fillRect(rx, ry, rightW, 384);
      drawTile(ctx, shown[1], loaded[1], rx + 10, ry + 10, rightW - 20, 364, press, { size: 'lg', showMeta: true });
    }
    cy += 456;

    if (shown.length > 2) {
      ctx.save();
      ctx.strokeStyle = rule;
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(pad, cy);
      ctx.lineTo(pad + iw, cy);
      ctx.stroke();
      ctx.restore();
      cy += 28;
      const sGap = 16;
      const cols = 5;
      const cw = Math.floor((iw - sGap * (cols - 1)) / cols);
      for (let i = 2; i < shown.length; i++) {
        const idx = i - 2;
        const r = Math.floor(idx / cols);
        const c = idx % cols;
        const tx = pad + c * (cw + sGap);
        const ty = cy + r * (cw + sGap);
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(tx + 5, ty + 5, cw, cw);
        ctx.fillStyle = matBg;
        ctx.fillRect(tx, ty, cw, cw);
        drawTile(ctx, shown[i], loaded[i], tx + 5, ty + 5, cw - 10, cw - 10, press, { size: 'sm' });
      }
      const rows = Math.ceil((shown.length - 2) / cols);
      cy += rows * (cw + sGap) + 12;
    }

    ctx.fillStyle = press.inkMuted;
    ctx.font = `500 13px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    ctx.fillText('STUBSETS // PERSONAL LIVE ARCHIVE', pad, H - 36);
    drawBarcode(ctx, pad + iw - 140, H - 52, 30, press.ink);
    return canvas;
  }

  // Editorial Cover & Club Flyer (both tiered full-color pyramid bills)
  const isClub = input.theme === 'club';
  const pad = 52;
  const iw = W - pad * 2;
  ctx.strokeStyle = isClub ? press.spot1 : rule;
  ctx.lineWidth = isClub ? 8 : 3;
  ctx.strokeRect(isClub ? 4 : 1.5, isClub ? 4 : 1.5, W - (isClub ? 8 : 3), H - (isClub ? 8 : 3));

  let cy = pad;
  if (!isClub) {
    ctx.fillStyle = press.inkMuted;
    ctx.font = `500 13px ${FONT_MONO}`;
    ctx.textBaseline = 'top';
    ctx.fillText('STUBSETS · ARCHIVE EDITION', pad, cy);
    ctx.textAlign = 'right';
    ctx.fillText(`${shown.length} OF ${input.totalMatching} ACTS`, pad + iw, cy);
    ctx.textAlign = 'left';
    cy += 26;
    ctx.strokeStyle = rule;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, cy);
    ctx.lineTo(pad + iw, cy);
    ctx.stroke();
    cy += 28;
  }

  // Title
  ctx.fillStyle = press.ink;
  ctx.font = isClub ? `400 62px ${FONT_BRUTAL}` : `400 84px ${FONT_POSTER}`;
  ctx.textBaseline = 'top';
  ctx.fillText(sortLabel.toUpperCase(), pad, cy);
  if (input.genreLabel && !isClub) {
    ctx.fillStyle = press.spot2;
    ctx.font = `italic 400 50px ${FONT_SERIF}`;
    ctx.fillText(input.genreLabel, pad, cy + 84);
  }
  if (isClub) {
    const tag = input.genreLabel ? input.genreLabel.toUpperCase() : 'ALL ARTISTS';
    ctx.font = `400 32px ${FONT_POSTER}`;
    const tw = ctx.measureText(tag).width + 28;
    ctx.fillStyle = press.spot2;
    ctx.fillRect(pad + iw - tw, cy + 4, tw, 48);
    ctx.fillStyle = contrastInk(press.spot2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, pad + iw - tw / 2, cy + 29);
    ctx.textAlign = 'left';
  }
  drawFilterChips(ctx, chips, pad, isClub ? cy + 80 : cy + 16, pad + iw, press, false, !isClub);
  cy += isClub ? 124 : input.genreLabel ? 148 : 102;

  if (isClub) {
    ctx.fillStyle = press.ink;
    ctx.fillRect(pad, cy - 16, iw, 4);
  }

  const drawBand = (label: string, bg: string, fg: string) => {
    ctx.fillStyle = bg;
    ctx.fillRect(pad, cy, iw, 32);
    ctx.fillStyle = fg;
    ctx.font = `400 16px ${FONT_BRUTAL}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(label, pad + 12, cy + 17);
    cy += 42;
  };

  if (shown[0]) {
    if (isClub) drawBand('HEADLINER', press.spot1, contrastInk(press.spot1));
    drawTile(ctx, shown[0], loaded[0], pad, cy, iw, 460, press, {
      size: 'hero',
      showMeta: true,
      accentRule: true,
      titleFont: isClub ? 'brutal' : 'poster',
      ghostRank: !isClub,
    });
    cy += 476;
  }

  const co = shown.slice(1, 3);
  if (co.length) {
    if (isClub) drawBand('CO-HEADLINERS', press.ink, press.paper);
    const gap = 14;
    const cw = Math.floor((iw - gap * (co.length - 1)) / co.length);
    for (let i = 0; i < co.length; i++) {
      drawTile(ctx, co[i], loaded[1 + i], pad + i * (cw + gap), cy, cw, 390, press, {
        size: 'lg',
        showMeta: true,
        titleFont: isClub ? 'brutal' : 'poster',
      });
    }
    cy += 406;
  }

  const main = shown.slice(3, 7);
  if (main.length) {
    if (isClub) drawBand('MAIN BILL', press.spot2, contrastInk(press.spot2));
    const gap = 12;
    const cw = Math.floor((iw - gap * 3) / 4);
    for (let i = 0; i < main.length; i++) {
      drawTile(ctx, main[i], loaded[3 + i], pad + i * (cw + gap), cy, cw, 260, press, {
        size: 'md',
        titleFont: isClub ? 'brutal' : 'poster',
      });
    }
    cy += 274;
  }

  const under = shown.slice(7, 13);
  if (under.length) {
    const gap = 10;
    const cw = Math.floor((iw - gap * 5) / 6);
    for (let i = 0; i < under.length; i++) {
      drawTile(ctx, under[i], loaded[7 + i], pad + i * (cw + gap), cy, cw, cw, press, { size: 'sm' });
    }
    cy += cw + 20;
  }

  // Footer
  ctx.strokeStyle = isClub ? press.ink : rule;
  ctx.lineWidth = isClub ? 2 : 1;
  ctx.beginPath();
  ctx.moveTo(pad, H - 58);
  ctx.lineTo(pad + iw, H - 58);
  ctx.stroke();
  ctx.fillStyle = isClub ? press.ink : press.inkMuted;
  ctx.font = `600 13px ${FONT_MONO}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(isClub ? 'STUBSETS.COM' : 'VERIFIED LIVE ARCHIVE · STUBSETS.COM', pad, H - 34);
  if (input.yearSpan) {
    ctx.textAlign = 'right';
    ctx.fillText(input.yearSpan, pad + iw, H - 34);
    ctx.textAlign = 'left';
  }
  return canvas;
}

/** Browser helper: renders the artist poster PNG and triggers a file download. */
export async function downloadArtistPosterPng(
  input: ArtistPosterRenderInput,
  deps: ArtistPosterCanvasDeps = {},
): Promise<string> {
  const canvas = await renderArtistPosterCanvas(input, deps);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode PNG.'))), 'image/png');
  });
  const filename = artistPosterFileName({
    sort: input.sort,
    genreLabel: input.genreLabel,
    q: input.searchQuery,
    theme: input.theme,
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}
