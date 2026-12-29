import React, { useEffect, useMemo, useRef, useState } from 'react';
import { genresApi, type GenresList, type LoggedEvent } from '../services/lineupApi';
import { genresByArtist } from '../services/genres';
import { yearGenres } from '../services/genreInsights';
import {
  cardContent,
  cardEvents,
  cardFileName,
  cardText,
  searchCards,
  yearGenreCardContent,
  yearGenreCardFileName,
  yearGenreCardText,
  type CardContent,
  type CardOptions,
  type YearGenreCardContent,
  type YearGenreCardOptions,
} from '../services/shareCard';
import { eventYear, whenLabel } from '../services/format';
import { eventTitle } from '../services/series';
import { stubPiecesShared } from '../services/ticket';
import { parseStubStyle, type StubStyle } from '../services/theme';
import { TicketStylePicker } from './ThemePicker';
import { artistSummaries, sortArtists } from '../services/artists';
import { resolveArtistPortraits, useMemberPortraits, type MemberPortraitsResponse } from '../services/portraits';
import { Segmented } from './ui/Segmented';
import { GigPosterStudio } from './gigPoster/GigPosterStudio';

// Event cards: pick a show you went to, choose what shows, and save the card
// as a PNG. The card is drawn here in the browser; nothing is sent to the
// server. Private fields never reach CardContent, so they are never drawn.

const W = 1200;
const H = 630;
const PERF_X = 860;
const MARGIN = 40;

interface Palette {
  page: string;
  paper: string;
  paper2: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  display: string;
  sans: string;
  mono: string;
  headTransform: string;
  headColor: string;
  headShadow: string;
  rule: string;
}

// Canvas ignores colour strings it cannot parse (color-mix() from the CSS vars
// is one), so each value is tested on a probe and falls back when it is not usable.
let probe: CanvasRenderingContext2D | null = null;
function usableColour(value: string): string | null {
  if (!value) return null;
  if (!probe) probe = document.createElement('canvas').getContext('2d');
  if (!probe) return null;
  probe.fillStyle = '#000000';
  probe.fillStyle = value;
  return probe.fillStyle === '#000000' && value.trim().toLowerCase() !== '#000000' ? null : value;
}

function palette(style: StubStyle): Palette {
  const probeEl = document.createElement('div');
  probeEl.className = 'ticket-card';
  probeEl.dataset.stub = style;
  probeEl.style.position = 'fixed';
  probeEl.style.visibility = 'hidden';
  probeEl.style.pointerEvents = 'none';
  document.body.appendChild(probeEl);
  try {
    const cs = getComputedStyle(probeEl);
    const rootCs = getComputedStyle(document.documentElement);
    const colour = (name: string, fallback: string, src: CSSStyleDeclaration = cs) =>
      usableColour(src.getPropertyValue(name).trim()) ?? fallback;
    const font = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
    const paper = colour('--la-paper', '#1a1a1f');
    const ink = colour('--la-text', '#ededf0');
    return {
      page: colour('--la-page', '#0e0e11', rootCs),
      paper,
      paper2: colour('--la-paper-2', paper),
      ink,
      muted: colour('--la-text-muted', '#a1a1aa'),
      line: colour('--la-perf', colour('--la-line-strong', '#3d3d46')),
      accent: colour('--la-accent', '#fbbf24'),
      display: font('--font-display', 'Newsreader, ui-serif, Georgia, serif'),
      sans: cs.getPropertyValue('--stub-font-body').trim() || font('--font-sans', 'system-ui, sans-serif'),
      mono: font('--font-mono', 'ui-monospace, Menlo, monospace'),
      headTransform: cs.getPropertyValue('--stub-head-transform').trim(),
      headColor: colour('--stub-head-color', ink),
      headShadow: cs.getPropertyValue('--stub-head-shadow').trim(),
      rule: cs.getPropertyValue('--stub-rule').trim(),
    };
  } finally {
    probeEl.remove();
  }
}

// Words wrapped to maxW, as lines.
function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const trial = cur ? `${cur} ${word}` : word;
    if (!cur || ctx.measureText(trial).width <= maxW) cur = trial;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// At most maxLines lines; the last one gets an ellipsis when text is cut.
function fit(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const lines = wrap(ctx, text, maxW);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last.length > 1 && ctx.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last.trimEnd()}…`;
  return kept;
}

function drawTicketPaper(ctx: CanvasRenderingContext2D, p: Palette, style: StubStyle): void {
  // Backdrop, then the ticket body, notched at the perforation.
  ctx.fillStyle = p.page;
  ctx.fillRect(0, 0, W, H);
  const grad = ctx.createLinearGradient(MARGIN, MARGIN, W - MARGIN, H - MARGIN);
  grad.addColorStop(0, p.paper);
  grad.addColorStop(1, p.paper2);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(MARGIN, MARGIN, W - MARGIN * 2, H - MARGIN * 2, 18);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(MARGIN, MARGIN, W - MARGIN * 2, H - MARGIN * 2, 18);
  ctx.clip();

  if (style === 'raffle') {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-Math.PI / 6);
    for (let x = -W; x < W; x += 48) {
      ctx.fillRect(x, -H, 24, H * 2);
    }
  } else if (style === 'riso') {
    ctx.fillStyle = 'rgba(244, 114, 182, 0.22)';
    for (let x = MARGIN; x < W - MARGIN; x += 12) {
      for (let y = MARGIN; y < H - MARGIN; y += 12) {
        ctx.beginPath();
        ctx.arc(x, y, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  if (p.rule && p.rule !== 'none') {
    ctx.strokeStyle = p.accent;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2;
    ctx.strokeRect(MARGIN + 10, MARGIN + 10, W - MARGIN * 2 - 20, H - MARGIN * 2 - 20);
    ctx.strokeRect(MARGIN + 16, MARGIN + 16, W - MARGIN * 2 - 32, H - MARGIN * 2 - 32);
  }
  ctx.restore();

  const notch = (y: number) => {
    ctx.fillStyle = p.page;
    ctx.beginPath();
    ctx.arc(PERF_X, y, 22, 0, Math.PI * 2);
    ctx.fill();
  };
  notch(MARGIN);
  notch(H - MARGIN);

  ctx.save();
  ctx.strokeStyle = p.line;
  ctx.lineWidth = 3;
  ctx.setLineDash([12, 10]);
  ctx.beginPath();
  ctx.moveTo(PERF_X, MARGIN + 26);
  ctx.lineTo(PERF_X, H - MARGIN - 26);
  ctx.stroke();
  ctx.restore();
}

function drawHeadlineText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, p: Palette): void {
  if (p.headShadow && p.headShadow !== 'none') {
    ctx.fillStyle = p.accent;
    ctx.fillText(text, x + 5, y + 3);
  }
  ctx.fillStyle = p.headColor;
  ctx.fillText(text, x, y);
}

function drawCard(canvas: HTMLCanvasElement, c: CardContent, p: Palette, style: StubStyle): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  canvas.width = W;
  canvas.height = H;

  drawTicketPaper(ctx, p, style);

  // Body.
  const bodyX = MARGIN + 56;
  const bodyW = PERF_X - bodyX - 60;
  let y = MARGIN + 80;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = p.muted;
  ctx.font = `600 24px ${p.mono}`;
  ctx.fillText(c.kicker.toUpperCase(), bodyX, y);

  const rawBig = c.big.join(' & ');
  const bigText = p.headTransform === 'uppercase' ? rawBig.toUpperCase() : rawBig;
  // The largest size at which the big line fits in two lines (or the smallest, cut with an ellipsis).
  let bigSize = 44;
  for (const size of [84, 68, 56, 44]) {
    bigSize = size;
    ctx.font = `600 ${size}px ${p.display}`;
    if (wrap(ctx, bigText, bodyW).length <= 2) break;
  }
  ctx.font = `600 ${bigSize}px ${p.display}`;
  const bigLines = fit(ctx, bigText, bodyW, 2);
  y += 110;
  for (const line of bigLines) {
    drawHeadlineText(ctx, line, bodyX, y, p);
    y += bigSize * 1.05;
  }

  if (c.eventLine) {
    ctx.font = `italic 400 34px ${p.display}`;
    ctx.fillStyle = p.ink;
    for (const line of fit(ctx, c.eventLine, bodyW, 1)) {
      ctx.fillText(line, bodyX, y + 6);
      y += 44;
    }
  }

  if (c.small) {
    ctx.font = `400 28px ${p.sans}`;
    ctx.fillStyle = p.muted;
    for (const line of fit(ctx, c.small, bodyW, 2)) {
      y += 6;
      ctx.fillText(line, bodyX, y + 30);
      y += 36;
    }
  }

  const footer = [c.when, c.where].filter(Boolean).join(' · ');
  if (footer) {
    ctx.font = `400 26px ${p.sans}`;
    ctx.fillStyle = p.muted;
    const lines = fit(ctx, footer, bodyW, 2);
    lines.forEach((line, i) => ctx.fillText(line, bodyX, H - MARGIN - 70 + i * 34));
  }

  // Stub end: only the pieces that are shared (never admit or ticket facts).
  const stubX = PERF_X + 40;
  const stubW = W - MARGIN - 40 - stubX;
  const pieces = stubPiecesShared({ shortDate: Boolean(c.stub.shortDate), went: c.stub.went }, 4);
  const centre = stubX + stubW / 2;

  if (pieces.includes('shortDate') && c.stub.shortDate) {
    const parts = c.stub.shortDate;
    const boxW = 72;
    const gap = 10;
    const total = parts.length * boxW + (parts.length - 1) * gap;
    let bx = centre - total / 2;
    ctx.font = `600 34px ${p.mono}`;
    ctx.textAlign = 'center';
    for (const part of parts) {
      ctx.strokeStyle = p.ink;
      ctx.lineWidth = 2;
      ctx.strokeRect(bx, MARGIN + 80, boxW, 64);
      ctx.fillStyle = p.ink;
      ctx.fillText(part, bx + boxW / 2, MARGIN + 125);
      bx += boxW + gap;
    }
    ctx.textAlign = 'left';
  }

  if (pieces.includes('went')) {
    ctx.save();
    ctx.translate(centre, 300);
    ctx.rotate(-0.16);
    ctx.font = `700 76px ${p.display}`;
    ctx.textAlign = 'center';
    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 5;
    ctx.strokeRect(-120, -62, 240, 96);
    ctx.fillStyle = p.accent;
    ctx.fillText('WENT', 0, 14);
    ctx.restore();
    ctx.textAlign = 'left';
  }

  if (pieces.includes('shorthand')) {
    ctx.font = `600 34px ${p.mono}`;
    ctx.fillStyle = p.ink;
    ctx.textAlign = 'center';
    ctx.fillText(c.stub.code, centre, 420);
    ctx.textAlign = 'left';
  }

  if (pieces.includes('barcode')) {
    const unit = 1.5;
    const total = c.stub.bars.reduce((sum, b) => sum + b * unit, 0);
    let bx = centre - total / 2;
    ctx.fillStyle = p.ink;
    c.stub.bars.forEach((b, i) => {
      if (i % 2 === 0) ctx.fillRect(bx, 452, b * unit, 90);
      bx += b * unit;
    });
  }
}

function drawYearGenreCard(canvas: HTMLCanvasElement, c: YearGenreCardContent, p: Palette, style: StubStyle): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  canvas.width = W;
  canvas.height = H;

  drawTicketPaper(ctx, p, style);

  const bodyX = MARGIN + 56;
  const bodyW = PERF_X - bodyX - 60;
  let y = MARGIN + 78;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = p.muted;
  ctx.font = `600 22px ${p.mono}`;
  ctx.fillText(c.kicker.toUpperCase(), bodyX, y);

  y += 58;
  ctx.font = `600 46px ${p.display}`;
  const title = p.headTransform === 'uppercase' ? c.title.toUpperCase() : c.title;
  drawHeadlineText(ctx, title, bodyX, y, p);

  const maxShare = Math.max(0.01, ...c.rows.map((r) => r.share));
  y += 42;
  c.rows.slice(0, 5).forEach((r, idx) => {
    const label = `${idx + 1}. ${r.name}${r.act ? ` · ${r.act}` : ''}`;
    ctx.font = `500 24px ${p.sans}`;
    ctx.fillStyle = p.ink;
    ctx.fillText(fit(ctx, label, bodyW - 90, 1)[0] ?? label, bodyX, y);
    if (r.pct) {
      ctx.font = `600 22px ${p.mono}`;
      ctx.fillStyle = p.muted;
      ctx.textAlign = 'right';
      ctx.fillText(r.pct, bodyX + bodyW, y);
      ctx.textAlign = 'left';
    }
    y += 10;
    ctx.fillStyle = p.line;
    ctx.fillRect(bodyX, y, bodyW, 8);
    ctx.fillStyle = p.accent;
    ctx.fillRect(bodyX, y, Math.max(8, (r.share / maxShare) * bodyW), 8);
    y += 42;
  });

  ctx.font = `500 22px ${p.mono}`;
  ctx.fillStyle = p.muted;
  ctx.fillText(c.footer, bodyX, H - MARGIN - 46);

  const stubX = PERF_X + 40;
  const stubW = W - MARGIN - 40 - stubX;
  const centre = stubX + stubW / 2;

  ctx.font = `700 54px ${p.display}`;
  ctx.fillStyle = p.accent;
  ctx.textAlign = 'center';
  ctx.fillText(c.stub.year, centre, MARGIN + 150);

  ctx.font = `600 32px ${p.mono}`;
  ctx.fillStyle = p.ink;
  ctx.fillText(c.stub.code, centre, 380);
  ctx.textAlign = 'left';

  const unit = 1.5;
  const total = c.stub.bars.reduce((sum, b) => sum + b * unit, 0);
  let bx = centre - total / 2;
  ctx.fillStyle = p.ink;
  c.stub.bars.forEach((b, i) => {
    if (i % 2 === 0) ctx.fillRect(bx, 452, b * unit, 90);
    bx += b * unit;
  });
}

// The "Most seen" card (docs/specs/artist-photo-showcase.md §6): totals and the top three names on the left,
// the six most-seen acts' large photos in a 3×2 grid on the right (a letter tile when there is none).
interface MostSeenTile {
  name: string;
  count: number;
  photo?: string;
  initials: string;
  hue: number;
}
interface MostSeenContent {
  shows: number;
  artists: number;
  top: MostSeenTile[];
}

const mostSeenText = (c: MostSeenContent) =>
  `Most seen: ${c.shows} shows, ${c.artists} artists. ${c.top
    .slice(0, 3)
    .map((t, i) => `${i + 1}. ${t.name}, ${t.count} times`)
    .join('. ')}.`;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous'; // /portraits/* sends CORS headers, so the canvas stays exportable.
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// Cover-crops img into the box, weighted towards the top (faces), like object-position 50% 22%.
function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number): void {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const sw = w / scale;
  const sh = h / scale;
  const sx = (img.naturalWidth - sw) * 0.5;
  const sy = (img.naturalHeight - sh) * 0.22;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function fitFont(ctx: CanvasRenderingContext2D, text: string, weight: string, size: number, family: string, maxW: number): void {
  let px = size;
  ctx.font = `${weight} ${px}px ${family}`;
  while (px > 24 && ctx.measureText(text).width > maxW) {
    px -= 2;
    ctx.font = `${weight} ${px}px ${family}`;
  }
}

function drawMostSeenCard(
  canvas: HTMLCanvasElement,
  c: MostSeenContent,
  imgs: Array<HTMLImageElement | null>,
  p: Palette,
  look: { poster: string; second: string },
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  canvas.width = W;
  canvas.height = H;
  ctx.fillStyle = p.page;
  ctx.fillRect(0, 0, W, H);
  // A faint accent wash on the text side, as on the banners; skipped where the browser cannot mix colours.
  const tint = usableColour(`color-mix(in oklab, ${p.accent} 18%, ${p.page})`);
  if (tint) {
    const wash = ctx.createLinearGradient(0, 0, 640, 0);
    wash.addColorStop(0, tint);
    wash.addColorStop(1, p.page);
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, W, H);
  }

  const left = 64;
  const textW = 520;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const shows = `${c.shows} ${c.shows === 1 ? 'SHOW' : 'SHOWS'}.`;
  const artists = `${c.artists} ${c.artists === 1 ? 'ARTIST' : 'ARTISTS'}.`;
  fitFont(ctx, shows, '400', 92, look.poster, textW);
  ctx.fillStyle = p.ink;
  ctx.fillText(shows, left, 150);
  fitFont(ctx, artists, '400', 92, look.poster, textW);
  ctx.fillStyle = look.second;
  ctx.fillText(artists, left, 252);

  ctx.font = `600 20px ${p.mono}`;
  ctx.fillStyle = p.muted;
  ctx.fillText('MOST SEEN', left, 330);
  let y = 378;
  c.top.slice(0, 3).forEach((t, i) => {
    const count = `${t.count}×`;
    ctx.font = `600 26px ${p.mono}`;
    const countW = ctx.measureText(count).width;
    ctx.font = `500 34px ${p.display}`;
    ctx.fillStyle = p.ink;
    const line = `${i + 1}. ${t.name}`;
    ctx.fillText(fit(ctx, line, textW - countW - 16, 1)[0] ?? line, left, y);
    ctx.font = `600 26px ${p.mono}`;
    ctx.fillStyle = look.second;
    ctx.textAlign = 'right';
    ctx.fillText(count, left + textW, y);
    ctx.textAlign = 'left';
    y += 54;
  });

  ctx.font = `500 22px ${p.mono}`;
  ctx.fillStyle = p.muted;
  ctx.fillText('stubsets.com', left, H - 48);

  const gx = 620;
  const gy = 40;
  const gap = 8;
  const cw = (W - 40 - gx - gap * 2) / 3;
  const ch = (H - 80 - gap) / 2;
  c.top.slice(0, 6).forEach((t, i) => {
    const x = gx + (i % 3) * (cw + gap);
    const yy = gy + Math.floor(i / 3) * (ch + gap);
    const img = imgs[i];
    if (img) drawCover(ctx, img, x, yy, cw, ch);
    else {
      ctx.fillStyle = `hsl(${t.hue} 45% 32%)`;
      ctx.fillRect(x, yy, cw, ch);
      ctx.font = `400 72px ${look.poster}`;
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.textAlign = 'center';
      ctx.fillText(t.initials, x + cw / 2, yy + ch / 2 + 26);
      ctx.textAlign = 'left';
    }
    const shade = ctx.createLinearGradient(0, yy + ch - 70, 0, yy + ch);
    shade.addColorStop(0, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.75)');
    ctx.fillStyle = shade;
    ctx.fillRect(x, yy + ch - 70, cw, 70);
    ctx.font = `600 18px ${p.sans}`;
    ctx.fillStyle = '#ffffff';
    const name = fit(ctx, t.name, cw - 20, 1)[0] ?? t.name;
    ctx.fillText(name, x + 10, yy + ch - 14);
  });
}

function mostSeenContent(cards: LoggedEvent[], portraits?: MemberPortraitsResponse): MostSeenContent | null {
  const ranked = sortArtists(artistSummaries(cards), 'most');
  if (!ranked.length) return null;
  return {
    shows: cards.length,
    artists: ranked.length,
    top: ranked.slice(0, 6).map((a) => {
      const r = resolveArtistPortraits({ key: a.key, name: a.name }, portraits, { size: 256 });
      const it = r.mode === 'single' ? r.items[0] : undefined;
      return { name: a.name, count: a.events.length, photo: it?.urlLg, initials: it?.initials ?? a.name.charAt(0).toUpperCase(), hue: it?.hue ?? 260 };
    }),
  };
}

// Waits for the fonts and photos, then draws. Returns false when nothing was drawn.
async function paintMostSeen(canvas: HTMLCanvasElement, c: MostSeenContent, style: StubStyle, cancelled: () => boolean = () => false): Promise<boolean> {
  const p = palette(style);
  const rootCs = getComputedStyle(document.documentElement);
  const look = {
    poster: rootCs.getPropertyValue('--font-poster').trim() || "'Anton', Impact, sans-serif",
    second: usableColour(rootCs.getPropertyValue('--la-second').trim()) ?? '#f472b6',
  };
  const [, imgs] = await Promise.all([
    Promise.allSettled([document.fonts.ready, document.fonts.load(`400 92px ${look.poster}`), document.fonts.load(`500 34px ${p.display}`), document.fonts.load(`600 20px ${p.mono}`)]),
    Promise.all(c.top.map((t) => (t.photo ? loadImage(t.photo) : Promise.resolve(null)))),
  ]);
  if (cancelled()) return false;
  drawMostSeenCard(canvas, c, imgs, p, look);
  return true;
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/** The Most seen card as an image for the share link preview: PNG, or JPEG when the PNG would be over 1 MB. */
export async function mostSeenCardImage(events: LoggedEvent[], today: string, portraits?: MemberPortraitsResponse): Promise<Blob | null> {
  const content = mostSeenContent(cardEvents(events, today), portraits);
  if (!content) return null;
  const canvas = document.createElement('canvas');
  if (!(await paintMostSeen(canvas, content, parseStubStyle(document.documentElement.dataset.stub)))) return null;
  const png = await toBlob(canvas, 'image/png');
  if (png && png.size <= 1_000_000) return png;
  const jpeg = await toBlob(canvas, 'image/jpeg', 0.88);
  return jpeg && jpeg.size <= 1_000_000 ? jpeg : null;
}

type GenreData = Pick<GenresList, 'genres' | 'vocabulary' | 'map'>;
const NO_GENRES: GenreData = { genres: [], vocabulary: { genres: [] }, map: [] };

export const ShareCards: React.FC<{ events: LoggedEvent[]; today: string; sample?: () => void }> = ({ events, today, sample }) => {
  const cards = useMemo(() => cardEvents(events, today), [events, today]);
  const [genreData, setGenreData] = useState<GenreData>(NO_GENRES);
  useEffect(() => {
    genresApi
      .list()
      .then((r) => setGenreData({ genres: r.genres, vocabulary: r.vocabulary, map: r.map }))
      .catch(() => setGenreData(NO_GENRES));
  }, []);
  const byArtist = useMemo(
    () => genresByArtist(genreData.genres, genreData.vocabulary, genreData.map),
    [genreData],
  );
  const yearResults = useMemo(() => {
    const years = [...new Set(cards.map((e) => eventYear(e)).filter((y): y is number => Boolean(y)))].sort((a, b) => b - a);
    return years
      .map((y) => yearGenres(cards, y, byArtist, genreData.vocabulary, today))
      .filter((r): r is NonNullable<typeof r> => r !== null);
  }, [cards, byArtist, genreData.vocabulary, today]);

  const posterYears = useMemo(
    () => [...new Set(cards.map((e) => eventYear(e)).filter((y): y is number => Boolean(y)))].sort((a, b) => b - a),
    [cards],
  );

  const [cardKind, setCardKind] = useState<'event' | 'yearGenres' | 'mostSeen' | 'gigPoster'>('event');
  const [stubStyle, setStubStyle] = useState<StubStyle>(() => parseStubStyle(document.documentElement.dataset.stub));
  const portraits = useMemberPortraits(cards.length);
  const msContent = useMemo(() => mostSeenContent(cards, portraits), [cards, portraits]);
  const msCanvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (cardKind !== 'mostSeen' || !msContent) return;
    let cancelled = false;
    const canvas = msCanvasRef.current;
    if (canvas) void paintMostSeen(canvas, msContent, stubStyle, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [cardKind, msContent, stubStyle]);
  const [pickedYear, setPickedYear] = useState<number | null>(null);
  const [ygOpts, setYgOpts] = useState<YearGenreCardOptions>({ artists: true, percentages: true });
  const ygCanvasRef = useRef<HTMLCanvasElement>(null);

  const selectedYearData = yearResults.find((r) => r.year === pickedYear) ?? yearResults[0] ?? null;
  const ygContent = useMemo(
    () => (selectedYearData ? yearGenreCardContent(selectedYearData, ygOpts) : null),
    [selectedYearData, ygOpts],
  );

  useEffect(() => {
    if (cardKind !== 'yearGenres' || !ygContent) return;
    let cancelled = false;
    const p = palette(stubStyle);
    void Promise.allSettled([
      document.fonts.ready,
      document.fonts.load(`600 46px ${p.display}`),
      document.fonts.load(`600 22px ${p.mono}`),
    ]).then(() => {
      const canvas = ygCanvasRef.current;
      if (cancelled || !canvas) return;
      drawYearGenreCard(canvas, ygContent, p, stubStyle);
    });
    return () => {
      cancelled = true;
    };
  }, [cardKind, ygContent, stubStyle]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const shown = useMemo(() => searchCards(cards, query), [cards, query]);
  const [opts, setOpts] = useState<CardOptions>({ acts: true, exactDates: true, venue: true });
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const selected = shown.find((e) => e.id === selectedId) ?? shown[0];
  const content = useMemo(() => (selected ? cardContent(selected, opts) : null), [selected, opts]);

  useEffect(() => {
    if (cardKind !== 'event' || !content) return;
    let cancelled = false;
    const p = palette(stubStyle);
    void Promise.allSettled([
      document.fonts.ready,
      document.fonts.load(`600 68px ${p.display}`),
      document.fonts.load(`600 24px ${p.mono}`),
    ]).then(() => {
      const canvas = canvasRef.current;
      if (cancelled || !canvas) return;
      drawCard(canvas, content, p, stubStyle);
    });
    return () => {
      cancelled = true;
    };
  }, [cardKind, content, stubStyle]);

  if (cards.length === 0) {
    return (
      <div role="region" aria-label="Event cards">
        <p className="text-sm text-text-muted">Cards are for shows you went to. Once you mark one as went, it shows up here.</p>
      </div>
    );
  }

  const saveMostSeen = () => {
    if (sample) {
      sample();
      return;
    }
    const canvas = msCanvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `most-seen-${today}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  };

  const saveYearGenre = () => {
    if (sample) {
      sample();
      return;
    }
    const canvas = ygCanvasRef.current;
    if (!canvas || !selectedYearData) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = yearGenreCardFileName(selectedYearData.year);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  };

  const save = () => {
    if (sample) {
      sample();
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || !selected) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = cardFileName(selected);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  };

  const toggle = (key: keyof CardOptions) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setOpts((o) => ({ ...o, [key]: e.target.checked }));

  const box = 'inline-flex min-h-11 items-center gap-2 text-sm text-text sm:min-h-9';

  return (
    <div className="space-y-4" role="region" aria-label="Event cards">
      <Segmented
        label="Card type"
        compact
        value={cardKind}
        onChange={setCardKind}
        options={[
          { value: 'event', label: 'Event card' },
          ...(yearResults.length > 0 ? [{ value: 'yearGenres' as const, label: 'Year in genres' }] : []),
          { value: 'mostSeen', label: 'Most seen' },
          { value: 'gigPoster', label: 'Gig Poster' },
        ]}
      />

      {cardKind === 'gigPoster' ? (
        <GigPosterStudio
          events={events}
          portraits={portraits}
          today={today}
          years={posterYears}
          defaultYear={posterYears[0] ?? null}
          lockShareSafe
          sample={sample}
        />
      ) : cardKind === 'mostSeen' && msContent ? (
        <div className="space-y-4">
          <canvas
            ref={msCanvasRef}
            role="img"
            aria-label={mostSeenText(msContent)}
            style={{ width: '100%', height: 'auto', display: 'block' }}
            className="rounded-card border border-line"
          />
          <button
            type="button"
            onClick={saveMostSeen}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-control border border-line-strong bg-surface-2 px-3 py-1.5 text-sm text-text hover:border-warn/60 sm:min-h-9"
          >
            Save as image
          </button>
        </div>
      ) : cardKind === 'yearGenres' && selectedYearData && ygContent ? (
        <div className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="share-year-genres" className="block text-sm text-text-muted">
              Year
            </label>
            <select
              id="share-year-genres"
              value={selectedYearData.year}
              onChange={(e) => setPickedYear(Number(e.target.value))}
              className="min-h-11 w-full rounded-control border border-line-strong bg-surface-2 px-3 text-sm text-text sm:min-h-9"
            >
              {yearResults.map((r) => (
                <option key={r.year} value={r.year}>
                  {r.year} ({r.knownSets} sets)
                </option>
              ))}
            </select>
          </div>

          <fieldset className="flex flex-wrap gap-x-5 gap-y-1">
            <legend className="mb-1 text-sm text-text-muted">What shows on the card</legend>
            <label className={box}>
              <input
                type="checkbox"
                checked={ygOpts.artists}
                onChange={(e) => setYgOpts((o) => ({ ...o, artists: e.target.checked }))}
              />{' '}
              Artists
            </label>
            <label className={box}>
              <input
                type="checkbox"
                checked={ygOpts.percentages}
                onChange={(e) => setYgOpts((o) => ({ ...o, percentages: e.target.checked }))}
              />{' '}
              Percentages
            </label>
          </fieldset>

          <TicketStylePicker value={stubStyle} onChange={setStubStyle} className="max-w-xs" />

          <canvas
            ref={ygCanvasRef}
            role="img"
            aria-label={yearGenreCardText(ygContent)}
            style={{ width: '100%', height: 'auto', display: 'block' }}
            className="rounded-card border border-line"
          />

          <button
            type="button"
            onClick={saveYearGenre}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-control border border-line-strong bg-surface-2 px-3 py-1.5 text-sm text-text hover:border-warn/60 sm:min-h-9"
          >
            Save as image
          </button>
        </div>
      ) : (
        <>
          <div className="space-y-2">
        <label htmlFor="share-card-search" className="block text-sm text-text-muted">
          Find an event
        </label>
        <input
          id="share-card-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Name, artist, venue or year"
          autoComplete="off"
          className="min-h-11 w-full rounded-control border border-line-strong bg-surface-2 px-3 text-sm text-text placeholder:text-text-muted sm:min-h-9"
        />
        <p className="text-xs text-text-muted" aria-live="polite">
          {query.trim() ? `${shown.length} of ${cards.length} events match` : `${cards.length} events`}
        </p>
      </div>

      <div className="space-y-2">
        <label htmlFor="share-card-event" className="block text-sm text-text-muted">
          Event
        </label>
        <select
          id="share-card-event"
          value={selected?.id ?? ''}
          onChange={(e) => setSelectedId(e.target.value)}
          disabled={shown.length === 0}
          className="min-h-11 w-full rounded-control border border-line-strong bg-surface-2 px-3 text-sm text-text disabled:opacity-60 sm:min-h-9"
        >
          {shown.length === 0 && <option value="">No events match</option>}
          {shown.map((e) => (
            <option key={e.id} value={e.id}>
              {`${eventTitle(e)} · ${whenLabel(e) ?? 'undated'}`}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="flex flex-wrap gap-x-5 gap-y-1">
        <legend className="mb-1 text-sm text-text-muted">What shows on the card</legend>
        <label className={box}>
          <input type="checkbox" checked={opts.acts} onChange={toggle('acts')} /> Who you saw
        </label>
        <label className={box}>
          <input type="checkbox" checked={opts.exactDates} onChange={toggle('exactDates')} /> Exact dates
        </label>
        <label className={box}>
          <input type="checkbox" checked={opts.venue} onChange={toggle('venue')} /> Venue
        </label>
      </fieldset>

      <TicketStylePicker value={stubStyle} onChange={setStubStyle} className="max-w-xs" />

      {content && (
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={cardText(content)}
          style={{ width: '100%', height: 'auto', display: 'block' }}
          className="rounded-card border border-line"
        />
      )}

      <button
        type="button"
        onClick={save}
        disabled={!selected}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-control border border-line-strong bg-surface-2 px-3 py-1.5 text-sm text-text hover:border-warn/60 disabled:opacity-60 sm:min-h-9"
      >
        Save image
      </button>
        </>
      )}
    </div>
  );
};
