// Deterministic HTML5 Canvas 2D PNG exporter for Gig Poster Studio
// (docs/specs/gig-poster-studio.md). Zero DOM-screenshot libraries.

import {
  posterFileName,
  type GigPosterModel,
  type PosterLogo,
  type PosterPress,
  type PosterRatio,
  type PosterTemplateId,
} from './gigPoster';

export interface CanvasSize {
  width: number;
  height: number;
}

export function posterDimensions(ratio: PosterRatio): CanvasSize {
  return ratio === '9:16' ? { width: 1080, height: 1920 } : { width: 1080, height: 1350 };
}

export interface CanvasImageLike {
  width: number;
  height: number;
  naturalWidth?: number;
  naturalHeight?: number;
}

export interface GigPosterCanvasDeps {
  createCanvas?: (width: number, height: number) => HTMLCanvasElement;
  loadImage?: (url: string, timeoutMs?: number) => Promise<CanvasImageLike | null>;
  ensureFonts?: (template: PosterTemplateId) => Promise<void>;
}

const FONT_DISPLAY = "'Anton', Impact, sans-serif";
const FONT_SANS = "'Plus Jakarta Sans', system-ui, sans-serif";
const FONT_SERIF = "'Newsreader', Georgia, serif";
const FONT_MONO = "'JetBrains Mono', 'Courier Prime', ui-monospace, monospace";

function defaultCreateCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

export async function ensurePosterFontsReady(template: PosterTemplateId): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const loads: Array<Promise<unknown>> = [
    document.fonts.ready,
    document.fonts.load(`400 72px ${FONT_DISPLAY}`),
    document.fonts.load(`700 32px ${FONT_SANS}`),
    document.fonts.load(`600 24px ${FONT_MONO}`),
  ];
  if (template === 'tour') {
    loads.push(document.fonts.load(`italic 400 24px ${FONT_SERIF}`));
  }
  await Promise.allSettled(loads);
}

export function loadCorsImage(url: string, timeoutMs = 4000): Promise<CanvasImageLike | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    const finish = (val: CanvasImageLike | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = url;
  });
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? [...clean].map((c) => c + c).join('') : clean;
  return [
    parseInt(full.slice(0, 2), 16) || 0,
    parseInt(full.slice(2, 4), 16) || 0,
    parseInt(full.slice(4, 6), 16) || 0,
  ];
}

// Deterministic PRNG for cached procedural paper grain.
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

const grainCache = new Map<string, HTMLCanvasElement>();

function getGrainTile(press: PosterPress, createCanvas: (w: number, h: number) => HTMLCanvasElement): HTMLCanvasElement | null {
  const cached = grainCache.get(press.id);
  if (cached) return cached;
  const tile = createCanvas(160, 160);
  const gctx = tile.getContext('2d');
  if (!gctx || typeof gctx.createImageData !== 'function') return null;
  const imgData = gctx.createImageData(160, 160);
  const rng = mulberry32(press.isDark ? 918273 : 123457);
  const base = press.isDark ? 255 : 0;
  for (let i = 0; i < imgData.data.length; i += 4) {
    const v = rng();
    imgData.data[i] = base;
    imgData.data[i + 1] = base;
    imgData.data[i + 2] = base;
    imgData.data[i + 3] = Math.round(v * 26);
  }
  gctx.putImageData(imgData, 0, 0);
  grainCache.set(press.id, tile);
  return tile;
}

function drawPaperAndGrain(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  press: PosterPress,
  showGrain: boolean,
  createCanvas: (w: number, h: number) => HTMLCanvasElement,
): void {
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = press.paper;
  ctx.fillRect(0, 0, w, h);

  if (!showGrain) return;
  const tile = getGrainTile(press, createCanvas);
  if (!tile) return;
  ctx.save();
  ctx.globalCompositeOperation = press.blendMode;
  for (let x = 0; x < w; x += 160) {
    for (let y = 0; y < h; y += 160) {
      ctx.drawImage(tile as unknown as CanvasImageSource, x, y);
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.restore();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxW) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

// Render a festival logo into a bounded box, keeping full_color untouched and
// tinting mono_dark / mono_light via offscreen source-in.
async function drawLogoInBox(
  ctx: CanvasRenderingContext2D,
  logo: PosterLogo,
  x: number,
  y: number,
  maxW: number,
  maxH: number,
  tintColor: string,
  loadImg: (url: string) => Promise<CanvasImageLike | null>,
  createCanvas: (w: number, h: number) => HTMLCanvasElement,
): Promise<boolean> {
  const img = await loadImg(logo.url512);
  if (!img) return false;
  const nw = img.naturalWidth || img.width || logo.width || maxW;
  const nh = img.naturalHeight || img.height || logo.height || maxH;
  if (nw <= 0 || nh <= 0) return false;
  const scale = Math.min(maxW / nw, maxH / nh);
  const dw = Math.max(1, Math.round(nw * scale));
  const dh = Math.max(1, Math.round(nh * scale));
  const dx = Math.round(x + (maxW - dw) / 2);
  const dy = Math.round(y + (maxH - dh) / 2);

  if (logo.treatment === 'mono_dark' || logo.treatment === 'mono_light') {
    const off = createCanvas(dw, dh);
    const octx = off.getContext('2d');
    if (octx) {
      octx.clearRect(0, 0, dw, dh);
      octx.drawImage(img as unknown as CanvasImageSource, 0, 0, dw, dh);
      octx.globalCompositeOperation = 'source-in';
      octx.fillStyle = tintColor;
      octx.fillRect(0, 0, dw, dh);
      octx.globalCompositeOperation = 'source-over';
      ctx.drawImage(off as unknown as CanvasImageSource, dx, dy, dw, dh);
      return true;
    }
  }

  ctx.drawImage(img as unknown as CanvasImageSource, dx, dy, dw, dh);
  return true;
}

// Offscreen pixel-luminance duotone pass tinted to press.spot1 + press.paper.
function buildDuotoneCanvas(
  img: CanvasImageLike,
  size: number,
  press: PosterPress,
  createCanvas: (w: number, h: number) => HTMLCanvasElement,
): HTMLCanvasElement {
  const off = createCanvas(size, size);
  const octx = off.getContext('2d');
  if (!octx) return off;

  const nw = img.naturalWidth || img.width || size;
  const nh = img.naturalHeight || img.height || size;
  const side = Math.min(nw, nh);
  const sx = Math.round((nw - side) / 2);
  const sy = Math.round((nh - side) * 0.22);
  octx.drawImage(img as unknown as CanvasImageSource, sx, sy, side, side, 0, 0, size, size);

  if (typeof octx.getImageData === 'function' && typeof octx.putImageData === 'function') {
    const data = octx.getImageData(0, 0, size, size);
    const darkRgb = parseHexRgb(press.isDark ? press.paper : press.spot1);
    const lightRgb = parseHexRgb(press.isDark ? press.spot1 : press.paper);
    const px = data.data;
    for (let i = 0; i < px.length; i += 4) {
      const lum = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
      // High-contrast S-curve for print stamp punch.
      const t = Math.max(0, Math.min(1, (lum - 0.12) / 0.76));
      px[i] = Math.round(darkRgb[0] + (lightRgb[0] - darkRgb[0]) * t);
      px[i + 1] = Math.round(darkRgb[1] + (lightRgb[1] - darkRgb[1]) * t);
      px[i + 2] = Math.round(darkRgb[2] + (lightRgb[2] - darkRgb[2]) * t);
    }
    octx.putImageData(data, 0, 0);
  }
  return off;
}

async function drawSwiss(
  ctx: CanvasRenderingContext2D,
  model: GigPosterModel,
  w: number,
  h: number,
  loadImg: (url: string) => Promise<CanvasImageLike | null>,
  createCanvas: (w: number, h: number) => HTMLCanvasElement,
): Promise<void> {
  const { press, totals, months, swissArtists, logos, topCities, topVenues, keepsake, options } = model;
  const pad = 64;
  const contentW = w - pad * 2;
  const isTall = options.ratio === '9:16';

  // Header rule
  let y = pad + 24;
  ctx.textBaseline = 'alphabetic';
  ctx.font = `600 20px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  ctx.textAlign = 'left';
  ctx.fillText('STUBSETS · ARCHIVE INDEX', pad, y);
  ctx.textAlign = 'right';
  ctx.fillText(`${model.filterLabel.toUpperCase()} · ${options.ratio}`, w - pad, y);
  ctx.textAlign = 'left';

  y += 18;
  ctx.strokeStyle = press.ink;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(w - pad, y);
  ctx.stroke();

  // Scope headline + KPIs
  y += 126;
  ctx.font = `400 ${model.density === 'sparse' ? 128 : 112}px ${FONT_DISPLAY}`;
  ctx.fillStyle = press.ink;
  ctx.fillText(model.scopeLabel, pad, y);

  const kpis = [
    { k: 'SHOWS', v: String(totals.shows), c: press.spot1 },
    { k: 'ACTS', v: String(totals.acts), c: press.ink },
    { k: 'CITIES', v: String(totals.cities), c: press.ink },
  ];
  let kx = w - pad;
  for (let i = kpis.length - 1; i >= 0; i--) {
    const item = kpis[i];
    ctx.textAlign = 'right';
    ctx.font = `600 18px ${FONT_MONO}`;
    ctx.fillStyle = press.inkMuted;
    ctx.fillText(item.k, kx, y - 58);
    ctx.font = `800 52px ${FONT_SANS}`;
    ctx.fillStyle = item.c;
    ctx.fillText(item.v, kx, y);
    kx -= 142;
  }
  ctx.textAlign = 'left';

  // 12-month density grid
  y += 58;
  ctx.font = `600 18px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  ctx.fillText('MONTHLY RHYTHM', pad, y);
  const partialTags = [
    model.yearOnlyCount > 0 ? `+${model.yearOnlyCount} YEAR ONLY` : '',
    model.undatedCount > 0 ? `+${model.undatedCount} UNDATED` : '',
  ]
    .filter(Boolean)
    .join('  ');
  if (partialTags) {
    ctx.textAlign = 'right';
    ctx.fillText(partialTags, w - pad, y);
    ctx.textAlign = 'left';
  }

  y += 24;
  const chartH = isTall ? 170 : 130;
  const maxM = Math.max(1, ...months.map((m) => m.count));
  const barGap = 12;
  const barW = (contentW - barGap * 11) / 12;
  for (let i = 0; i < 12; i++) {
    const m = months[i];
    const bx = pad + i * (barW + barGap);
    const active = m.count > 0;
    const bh = active ? Math.max(22, Math.round((m.count / maxM) * (chartH - 26))) : 8;
    ctx.fillStyle = active ? (m.count === maxM ? press.spot2 : press.spot1) : press.inkMuted;
    ctx.globalAlpha = active ? 1 : 0.22;
    ctx.fillRect(bx, y + chartH - bh, barW, bh);
    ctx.globalAlpha = 1;
    if (active) {
      ctx.font = `600 16px ${FONT_MONO}`;
      ctx.fillStyle = press.ink;
      ctx.textAlign = 'center';
      ctx.fillText(String(m.count), bx + barW / 2, y + chartH - bh - 8);
    }
    ctx.font = `600 16px ${FONT_MONO}`;
    ctx.fillStyle = press.inkMuted;
    ctx.textAlign = 'center';
    ctx.fillText(m.short.slice(0, 1), bx + barW / 2, y + chartH + 24);
  }
  ctx.textAlign = 'left';

  y += chartH + 54;

  // Artist roster
  if (swissArtists.length > 0) {
    ctx.font = `600 18px ${FONT_MONO}`;
    ctx.fillStyle = press.inkMuted;
    ctx.fillText('ARTIST ROSTER', pad, y);
    ctx.textAlign = 'right';
    ctx.fillText(`${totals.venues} VENUES`, w - pad, y);
    ctx.textAlign = 'left';
    y += 14;
    ctx.strokeStyle = press.inkMuted;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(w - pad, y);
    ctx.stroke();

    y += 38;
    const colW = (contentW - 44) / 2;
    const rowH = isTall ? 46 : 42;
    swissArtists.forEach((a, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const rx = pad + col * (colW + 44);
      const ry = y + row * rowH;

      ctx.font = `600 18px ${FONT_MONO}`;
      ctx.fillStyle = press.inkMuted;
      ctx.fillText(String(idx + 1).padStart(2, '0'), rx, ry);

      ctx.font = `700 24px ${FONT_SANS}`;
      ctx.fillStyle = options.highlightFavorites && a.favourite ? press.spot2 : press.ink;
      ctx.fillText(truncateText(ctx, a.name, colW - 96), rx + 36, ry);

      ctx.font = `600 18px ${FONT_MONO}`;
      ctx.fillStyle = press.inkMuted;
      ctx.textAlign = 'right';
      ctx.fillText(`${a.count}×`, rx + colW, ry);
      ctx.textAlign = 'left';
    });
    y += Math.ceil(swissArtists.length / 2) * rowH + 28;
  }

  // 9:16 Expansion: Top Cities & Venues
  if (isTall && (topCities.length > 0 || topVenues.length > 0)) {
    ctx.strokeStyle = press.inkMuted;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(w - pad, y);
    ctx.stroke();
    y += 34;

    const colW = (contentW - 44) / 2;
    const drawMiniList = (title: string, items: typeof topCities, startX: number) => {
      ctx.font = `600 18px ${FONT_MONO}`;
      ctx.fillStyle = press.inkMuted;
      ctx.fillText(title, startX, y);
      items.slice(0, 4).forEach((it, idx) => {
        const ly = y + 36 + idx * 36;
        ctx.font = `600 22px ${FONT_SANS}`;
        ctx.fillStyle = press.ink;
        ctx.fillText(truncateText(ctx, it.label, colW - 56), startX, ly);
        ctx.font = `600 18px ${FONT_MONO}`;
        ctx.fillStyle = press.inkMuted;
        ctx.textAlign = 'right';
        ctx.fillText(String(it.count), startX + colW, ly);
        ctx.textAlign = 'left';
      });
    };
    if (topCities.length > 0) drawMiniList('TOP CITIES', topCities, pad);
    if (topVenues.length > 0) drawMiniList('TOP VENUES', topVenues, pad + colW + 44);
  }

  // Optional festival logos row above footer
  const footerY = h - pad - 14;
  if (logos.length > 0) {
    const logoBoxW = 140;
    const logoBoxH = 52;
    const ly = footerY - 96;
    let lx = pad;
    for (const logo of logos.slice(0, 5)) {
      await drawLogoInBox(ctx, logo, lx, ly, logoBoxW, logoBoxH, press.ink, loadImg, createCanvas);
      lx += logoBoxW + 28;
    }
  }

  // Footer rail
  ctx.strokeStyle = press.ink;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(pad, footerY - 30);
  ctx.lineTo(w - pad, footerY - 30);
  ctx.stroke();

  ctx.font = `600 18px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  if (keepsake && (keepsake.topCrew.length > 0 || keepsake.avgRating !== undefined)) {
    const leftText =
      keepsake.topCrew.length > 0
        ? `TOP CREW · ${keepsake.topCrew.map((c) => `${c.name} (${c.count})`).join(' · ')}`
        : 'STUBSETS.COM';
    ctx.fillText(truncateText(ctx, leftText, contentW - 220), pad, footerY);
    if (keepsake.avgRating !== undefined) {
      ctx.fillStyle = press.spot1;
      ctx.textAlign = 'right';
      ctx.fillText(`AVG ★ ${keepsake.avgRating.toFixed(1)}`, w - pad, footerY);
      ctx.textAlign = 'left';
    }
  } else {
    ctx.fillText('STUBSETS.COM', pad, footerY);
    ctx.textAlign = 'right';
    ctx.fillText(totals.festivals > 0 ? `${totals.festivals} FESTIVALS` : `${totals.shows} SHOWS`, w - pad, footerY);
    ctx.textAlign = 'left';
  }
}

async function drawRiso(
  ctx: CanvasRenderingContext2D,
  model: GigPosterModel,
  w: number,
  h: number,
  loadImg: (url: string) => Promise<CanvasImageLike | null>,
  createCanvas: (w: number, h: number) => HTMLCanvasElement,
): Promise<void> {
  const { press, riso, totals, portrait, keepsake, options } = model;
  const pad = 64;
  const contentW = w - pad * 2;
  const isTall = options.ratio === '9:16';

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `600 20px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  ctx.fillText(`STUBSETS PRESENTS · ${model.filterLabel.toUpperCase()} LINEUP`, w / 2, pad + 24);

  // True Risograph overprint plates with misregistrationPx offset.
  const mis = Math.max(0, Math.min(4, options.misregistrationPx)) * 2;
  const titleSize = isTall ? 132 : 116;
  const titleY = pad + 150;
  ctx.font = `400 ${titleSize}px ${FONT_DISPLAY}`;

  ctx.save();
  ctx.globalCompositeOperation = press.blendMode;
  ctx.fillStyle = press.spot2;
  ctx.fillText(model.scopeLabel, w / 2 + mis, titleY + mis);
  ctx.fillStyle = press.spot1;
  ctx.fillText(model.scopeLabel, w / 2, titleY);
  ctx.globalCompositeOperation = 'source-over';
  ctx.restore();

  let y = titleY + 46;

  // Optional duotone #1 artist portrait stamp
  if (portrait) {
    const img = await loadImg(portrait.urlLg);
    if (img) {
      const box = isTall ? 164 : 128;
      const duotone = buildDuotoneCanvas(img, box, press, createCanvas);
      const px = Math.round(w / 2 - box / 2);
      ctx.drawImage(duotone as unknown as CanvasImageSource, px, y, box, box);
      ctx.strokeStyle = press.ink;
      ctx.lineWidth = 3;
      ctx.strokeRect(px, y, box, box);
      y += box + 36;
    }
  }

  // Wrap and draw tiered lineup wall
  const drawTierBlock = (
    acts: typeof riso.tier1,
    font: string,
    lineHeight: number,
    defaultColor: string,
    sep: string,
    maxY: number,
  ) => {
    if (acts.length === 0 || y >= maxY) return;
    ctx.font = font;
    const lines: Array<Array<{ text: string; color: string }>> = [];
    let cur: Array<{ text: string; color: string }> = [];
    let curW = 0;
    const sepW = ctx.measureText(` ${sep} `).width;

    for (const a of acts) {
      const label = `${a.name.toUpperCase()}${options.proportionalScale && a.count > 1 ? ` ×${a.count}` : ''}`;
      const lw = ctx.measureText(label).width;
      const color = options.highlightFavorites && a.favourite ? press.spot2 : defaultColor;
      if (cur.length > 0 && curW + sepW + lw > contentW) {
        lines.push(cur);
        cur = [{ text: label, color }];
        curW = lw;
      } else {
        if (cur.length > 0) curW += sepW;
        cur.push({ text: label, color });
        curW += lw;
      }
    }
    if (cur.length > 0) lines.push(cur);

    ctx.textAlign = 'left';
    for (const line of lines) {
      if (y + lineHeight > maxY) break;
      const totalW =
        line.reduce((acc, item) => acc + ctx.measureText(item.text).width, 0) +
        Math.max(0, line.length - 1) * sepW;
      let lx = (w - totalW) / 2;
      for (let i = 0; i < line.length; i++) {
        ctx.fillStyle = line[i].color;
        ctx.fillText(line[i].text, lx, y);
        lx += ctx.measureText(line[i].text).width;
        if (i < line.length - 1) {
          ctx.fillStyle = press.inkMuted;
          ctx.fillText(` ${sep} `, lx, y);
          lx += sepW;
        }
      }
      y += lineHeight;
    }
    ctx.textAlign = 'center';
    y += 18;
  };

  const footerY = h - pad - 14;
  const maxBodyY = footerY - 76;
  y += 28;

  if (riso.totalActs === 0) {
    ctx.font = `600 24px ${FONT_MONO}`;
    ctx.fillStyle = press.inkMuted;
    ctx.fillText(`${totals.shows} SHOWS LOGGED · NO ACTS MARKED YET`, w / 2, h / 2);
  } else {
    const t1Size = options.proportionalScale ? (riso.tight ? 52 : 64) : 40;
    const t2Size = options.proportionalScale ? (riso.tight ? 30 : 36) : 30;
    const t3Size = riso.tight ? 21 : 24;
    drawTierBlock(riso.tier1, `400 ${t1Size}px ${FONT_DISPLAY}`, t1Size * 1.15, press.spot1, '◆', maxBodyY);
    drawTierBlock(riso.tier2, `800 ${t2Size}px ${FONT_SANS}`, t2Size * 1.32, press.ink, '·', maxBodyY);
    drawTierBlock(riso.tier3, `600 ${t3Size}px ${FONT_SANS}`, t3Size * 1.4, press.ink, '/', maxBodyY);

    if (riso.moreActs > 0 && y <= maxBodyY) {
      ctx.font = `600 22px ${FONT_MONO}`;
      ctx.fillStyle = press.spot1;
      ctx.fillText(`+ ${riso.moreActs} MORE ACTS`, w / 2, Math.min(y + 12, maxBodyY));
    }
  }

  // Footer + Personal Keepsake AVG ★ pill only
  ctx.strokeStyle = press.inkMuted;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad, footerY - 34);
  ctx.lineTo(w - pad, footerY - 34);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.font = `600 18px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  ctx.fillText(`${totals.shows} SHOWS · ${totals.acts} ACTS`, pad, footerY);

  ctx.textAlign = 'right';
  if (keepsake?.avgRating !== undefined) {
    ctx.fillStyle = press.spot2;
    ctx.fillText(`AVG ★ ${keepsake.avgRating.toFixed(1)}`, w - pad, footerY);
  } else {
    ctx.fillText(totals.cities > 0 ? `${totals.cities} CITIES` : 'STUBSETS', w - pad, footerY);
  }
  ctx.textAlign = 'left';
}

async function drawTour(
  ctx: CanvasRenderingContext2D,
  model: GigPosterModel,
  w: number,
  h: number,
  loadImg: (url: string) => Promise<CanvasImageLike | null>,
  createCanvas: (w: number, h: number) => HTMLCanvasElement,
): Promise<void> {
  const { press, tour, totals, logos, keepsake, options } = model;
  const pad = 64;
  const contentW = w - pad * 2;
  const twoCol = tour.columns === 2;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `600 18px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  ctx.fillText(`OFFICIAL LIVE ITINERARY · ${model.filterLabel.toUpperCase()}`, w / 2, pad + 24);

  ctx.font = `400 ${model.density === 'sparse' ? 96 : 80}px ${FONT_DISPLAY}`;
  ctx.fillStyle = press.ink;
  ctx.fillText(`${model.scopeLabel} WORLD TOUR`, w / 2, pad + 116);

  ctx.font = `600 18px ${FONT_MONO}`;
  ctx.fillStyle = press.spot1;
  ctx.fillText(`${totals.shows} DATES · ${totals.cities} CITIES · ${totals.venues} VENUES`, w / 2, pad + 154);

  ctx.textAlign = 'left';
  const startY = pad + 206;
  const footerY = h - pad - 14;
  const availH = footerY - startY - (tour.moreDates > 0 ? 84 : 52);

  if (twoCol) {
    const colW = (contentW - 40) / 2;
    const rowsPerCol = Math.ceil(tour.rows.length / 2);
    const rowH = Math.min(54, Math.max(34, Math.floor(availH / Math.max(1, rowsPerCol))));
    tour.rows.forEach((row, idx) => {
      const col = idx % 2;
      const r = Math.floor(idx / 2);
      const rx = pad + col * (colW + 40);
      const ry = startY + r * rowH;

      ctx.font = `600 17px ${FONT_MONO}`;
      ctx.fillStyle = press.spot1;
      ctx.fillText(row.dateLabel, rx, ry);

      ctx.font = `700 20px ${FONT_SANS}`;
      ctx.fillStyle = press.ink;
      ctx.fillText(truncateText(ctx, row.title, colW - 190), rx + 106, ry);

      if (row.city) {
        ctx.font = `600 16px ${FONT_MONO}`;
        ctx.fillStyle = press.inkMuted;
        ctx.textAlign = 'right';
        ctx.fillText(truncateText(ctx, row.city.split(',')[0].toUpperCase(), 80), rx + colW, ry);
        ctx.textAlign = 'left';
      }
    });
  } else {
    const rowH = Math.min(108, Math.max(58, Math.floor(availH / Math.max(1, tour.rows.length))));
    for (let i = 0; i < tour.rows.length; i++) {
      const row = tour.rows[i];
      const ry = startY + i * rowH;

      ctx.font = `600 20px ${FONT_MONO}`;
      ctx.fillStyle = press.spot1;
      ctx.fillText(row.dateLabel, pad, ry);

      const titleMaxW = contentW - (row.logo ? 250 : 160);
      ctx.font = `700 ${model.density === 'sparse' ? 28 : 24}px ${FONT_SANS}`;
      ctx.fillStyle = press.ink;
      const titleText = truncateText(ctx, row.title, titleMaxW);
      ctx.fillText(titleText, pad + 132, ry);

      if (row.fiveStar) {
        const tw = ctx.measureText(titleText).width;
        ctx.font = `600 18px ${FONT_MONO}`;
        ctx.fillStyle = press.spot2;
        ctx.fillText('★5', pad + 144 + tw, ry);
      }

      const sub = [row.venue, row.city].filter(Boolean).join(' · ');
      if (sub) {
        ctx.font = `italic 400 20px ${FONT_SERIF}`;
        ctx.fillStyle = press.inkMuted;
        ctx.fillText(truncateText(ctx, sub, titleMaxW), pad + 132, ry + 26);
      }

      if (row.logo) {
        await drawLogoInBox(ctx, row.logo, w - pad - 96, ry - 26, 96, 42, press.ink, loadImg, createCanvas);
      }
    }
  }

  if (tour.moreDates > 0) {
    ctx.textAlign = 'center';
    ctx.font = `600 20px ${FONT_MONO}`;
    ctx.fillStyle = press.spot2;
    ctx.fillText(`+ ${tour.moreDates} MORE DATES`, w / 2, footerY - 52);
    ctx.textAlign = 'left';
  }

  if (twoCol && logos.length > 0) {
    const logoW = 110;
    const logoH = 38;
    const totalW = Math.min(4, logos.length) * (logoW + 20) - 20;
    let lx = Math.round((w - totalW) / 2);
    for (const logo of logos.slice(0, 4)) {
      await drawLogoInBox(ctx, logo, lx, footerY - 96, logoW, logoH, press.ink, loadImg, createCanvas);
      lx += logoW + 20;
    }
  }

  // Footer rail + Personal Keepsake TOP CREW
  ctx.strokeStyle = press.ink;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(pad, footerY - 30);
  ctx.lineTo(w - pad, footerY - 30);
  ctx.stroke();

  ctx.font = `600 18px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  const leftText =
    keepsake && keepsake.topCrew.length > 0
      ? `TOP CREW · ${keepsake.topCrew.map((c) => `${c.name} (${c.count})`).join(' · ')}`
      : 'STUBSETS ARCHIVE';
  ctx.fillText(truncateText(ctx, leftText, contentW - 100), pad, footerY);
  ctx.textAlign = 'right';
  ctx.fillText(options.ratio, w - pad, footerY);
  ctx.textAlign = 'left';
}

function drawThermal(ctx: CanvasRenderingContext2D, model: GigPosterModel, w: number, h: number): void {
  const { press, totals, tour, formats, barcode, keepsake, options } = model;
  const pad = 64;
  const contentW = w - pad * 2;
  const isTall = options.ratio === '9:16';

  let y = pad + 26;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `700 26px ${FONT_MONO}`;
  ctx.fillStyle = press.ink;
  ctx.fillText('STUBSETS BOX OFFICE', pad, y);

  ctx.font = `500 18px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  ctx.fillText(`MANIFEST // ${model.scopeLabel} // ${model.filterLabel.toUpperCase()}`, pad, y + 28);

  // Rotated WENT stamp
  ctx.save();
  ctx.translate(w - pad - 76, y + 12);
  ctx.rotate(-0.12);
  ctx.strokeStyle = press.spot1;
  ctx.lineWidth = 5;
  ctx.strokeRect(-72, -32, 144, 56);
  ctx.font = `400 36px ${FONT_DISPLAY}`;
  ctx.fillStyle = press.spot1;
  ctx.textAlign = 'center';
  ctx.fillText('WENT', 0, 10);
  ctx.restore();
  ctx.textAlign = 'left';

  y += 66;
  // 4-box KPI strip
  const boxes = [
    { k: 'SHOWS', v: totals.shows },
    { k: 'ACTS', v: totals.acts },
    { k: 'VENUES', v: totals.venues },
    { k: 'CITIES', v: totals.cities },
  ];
  const boxW = (contentW - 24) / 4;
  boxes.forEach((b, i) => {
    const bx = pad + i * (boxW + 8);
    ctx.strokeStyle = press.inkMuted;
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, y, boxW, 84);
    ctx.textAlign = 'center';
    ctx.font = `700 36px ${FONT_MONO}`;
    ctx.fillStyle = press.ink;
    ctx.fillText(String(b.v), bx + boxW / 2, y + 46);
    ctx.font = `500 15px ${FONT_MONO}`;
    ctx.fillStyle = press.inkMuted;
    ctx.fillText(b.k, bx + boxW / 2, y + 70);
  });
  ctx.textAlign = 'left';
  y += 120;

  // Format breakdown (non-empty only)
  if (formats.length > 0) {
    ctx.font = `600 18px ${FONT_MONO}`;
    ctx.fillStyle = press.inkMuted;
    ctx.fillText('FORMAT MIX', pad, y);
    ctx.textAlign = 'right';
    ctx.fillText('QTY', w - pad, y);
    ctx.textAlign = 'left';
    y += 32;
    for (const f of formats.slice(0, isTall ? 6 : 4)) {
      ctx.font = `600 22px ${FONT_MONO}`;
      ctx.fillStyle = press.ink;
      ctx.fillText(truncateText(ctx, f.label.toUpperCase(), contentW - 170), pad, y);
      ctx.textAlign = 'right';
      ctx.fillText(`${String(f.count).padStart(2, '0')} (${Math.round(f.share * 100)}%)`, w - pad, y);
      ctx.textAlign = 'left';
      y += 34;
    }
    y += 18;
  }

  // Itemized ledger rows
  ctx.font = `600 18px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  ctx.fillText('DATE / EVENT', pad, y);
  ctx.textAlign = 'right';
  ctx.fillText('CITY', w - pad, y);
  ctx.textAlign = 'left';
  y += 34;

  const ledgerCap = isTall ? 14 : model.density === 'sparse' ? 6 : 8;
  const shownRows = tour.rows.slice(0, ledgerCap);
  for (const row of shownRows) {
    ctx.font = `500 18px ${FONT_MONO}`;
    ctx.fillStyle = press.inkMuted;
    ctx.fillText(row.dateLabel, pad, y);

    ctx.font = `700 21px ${FONT_MONO}`;
    ctx.fillStyle = press.ink;
    ctx.fillText(truncateText(ctx, row.title.toUpperCase(), contentW - 260), pad + 118, y);

    if (row.city) {
      ctx.font = `500 18px ${FONT_MONO}`;
      ctx.fillStyle = press.inkMuted;
      ctx.textAlign = 'right';
      ctx.fillText(truncateText(ctx, row.city.split(',')[0].toUpperCase(), 130), w - pad, y);
      ctx.textAlign = 'left';
    }
    y += 38;
  }

  const moreLedger = Math.max(0, tour.totalDates - shownRows.length);
  if (moreLedger > 0) {
    ctx.font = `500 18px ${FONT_MONO}`;
    ctx.fillStyle = press.inkMuted;
    ctx.fillText(`+ ${moreLedger} MORE ITEMIZED DATES`, pad, y + 6);
  }

  // Barcode + Personal Keepsake CREW & AVG ★ at bottom
  const barcodeH = 68;
  const barcodeY = h - pad - barcodeH;
  const telemetryY = barcodeY - 22;

  if (keepsake && keepsake.topCrew.length > 0) {
    ctx.font = `600 16px ${FONT_MONO}`;
    ctx.fillStyle = press.inkMuted;
    ctx.fillText('CREW', pad, telemetryY - 56);
    ctx.font = `700 20px ${FONT_MONO}`;
    ctx.fillStyle = press.ink;
    ctx.fillText(
      truncateText(ctx, keepsake.topCrew.map((c) => `${c.name} ×${c.count}`).join(' / ').toUpperCase(), contentW),
      pad,
      telemetryY - 30,
    );
  }

  ctx.font = `600 18px ${FONT_MONO}`;
  ctx.fillStyle = press.inkMuted;
  ctx.fillText(
    model.yearOnlyCount > 0 || model.undatedCount > 0
      ? `PARTIAL: ${model.yearOnlyCount + model.undatedCount}`
      : 'VERIFIED LOG',
    pad,
    telemetryY,
  );
  ctx.textAlign = 'right';
  if (keepsake?.avgRating !== undefined) {
    ctx.fillStyle = press.spot1;
    ctx.fillText(`AVG ★ ${keepsake.avgRating.toFixed(1)}`, w - pad, telemetryY);
  } else {
    ctx.fillText(`NO. ${String(totals.shows).padStart(4, '0')}`, w - pad, telemetryY);
  }
  ctx.textAlign = 'left';

  const totalUnits = barcode.reduce((a, b) => a + b, 0) || 1;
  const unitW = contentW / totalUnits;
  let bx = pad;
  ctx.fillStyle = press.ink;
  for (let i = 0; i < barcode.length; i++) {
    const bw = barcode[i] * unitW;
    if (i % 2 === 0) ctx.fillRect(bx, barcodeY, Math.max(1, bw), barcodeH);
    bx += bw;
  }
}

export async function drawGigPoster(
  canvas: HTMLCanvasElement,
  model: GigPosterModel,
  deps: GigPosterCanvasDeps = {},
): Promise<void> {
  const { width, height } = posterDimensions(model.options.ratio);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const createCanvas = deps.createCanvas ?? defaultCreateCanvas;
  const loadImg = deps.loadImage ?? loadCorsImage;
  const ensureFonts = deps.ensureFonts ?? ensurePosterFontsReady;

  await ensureFonts(model.options.template);
  drawPaperAndGrain(ctx, width, height, model.press, model.options.showGrain, createCanvas);

  switch (model.options.template) {
    case 'swiss':
      await drawSwiss(ctx, model, width, height, loadImg, createCanvas);
      break;
    case 'riso':
      await drawRiso(ctx, model, width, height, loadImg, createCanvas);
      break;
    case 'tour':
      await drawTour(ctx, model, width, height, loadImg, createCanvas);
      break;
    case 'thermal':
      drawThermal(ctx, model, width, height);
      break;
  }
  // Guarantee clean composite state on exit.
  ctx.globalCompositeOperation = 'source-over';
}

export async function renderGigPosterToBlob(
  model: GigPosterModel,
  deps: GigPosterCanvasDeps = {},
): Promise<Blob | null> {
  const createCanvas = deps.createCanvas ?? defaultCreateCanvas;
  const { width, height } = posterDimensions(model.options.ratio);
  const canvas = createCanvas(width, height);
  await drawGigPoster(canvas, model, deps);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

export function canSharePngFile(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function' || typeof File === 'undefined') {
    return false;
  }
  try {
    return navigator.canShare({ files: [new File([''], 'poster.png', { type: 'image/png' })] });
  } catch {
    return false;
  }
}

export async function exportGigPosterPng(
  model: GigPosterModel,
  deps: GigPosterCanvasDeps = {},
): Promise<boolean> {
  if (model.empty) return false;
  const blob = await renderGigPosterToBlob(model, deps);
  if (!blob) return false;
  const filename = posterFileName(model.options.scope, model.options.template, model.options.ratio);

  if (canSharePngFile() && typeof navigator.share === 'function') {
    try {
      const file = new File([blob], filename, { type: 'image/png' });
      await navigator.share({ files: [file], title: `StubSets ${model.scopeLabel} Gig Poster` });
      return true;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return false;
      // Fall through to direct download when Web Share fails.
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
