import type { ArtistSort } from '../../services/artists';
import type { PosterPress } from '../../shared/posterPresses';
import { placeTiles } from '../../services/rankingTiles';
import {
  artistPosterHeaderChips,
  contrastInk,
  sortHeadingLabel,
  type ArtistPosterThemeId,
} from '../../services/artistPoster';
import { escapeHtml } from './page';

export interface ShareArtistPosterTile {
  rank: number;
  name: string;
  times: number;
  subtitle?: string;
  genre?: string;
  photo?: string;
  initials: string;
  hue: number;
}

export interface ShareArtistsPageView {
  displayName: string;
  backHref: string;
  theme: ArtistPosterThemeId;
  press: PosterPress;
  sort: ArtistSort;
  genreLabel?: string;
  searchQuery?: string;
  totalMatching: number;
  yearSpan?: string;
  tiles: ShareArtistPosterTile[];
}

const STYLE = `
*{box-sizing:border-box}
body{margin:0;font:14px/1.4 'Plus Jakarta Sans',system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:1040px;margin:0 auto;padding:20px 16px 48px}
.topbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:14px;font:500 12px/1 'JetBrains Mono',ui-monospace,monospace}
.topbar a{color:inherit;text-decoration:none;opacity:.8;border-bottom:1px solid currentColor;padding-bottom:2px}
.topbar a:hover{opacity:1}
.f-poster{font-family:'Anton',Impact,'Arial Narrow Bold',sans-serif;text-transform:uppercase;letter-spacing:-0.01em;line-height:0.86}
.f-serif{font-family:'Newsreader',Georgia,serif;font-style:italic;font-weight:400;letter-spacing:-0.02em}
.f-brutal{font-family:'Rubik Mono One','Plus Jakarta Sans',Impact,sans-serif;text-transform:uppercase;letter-spacing:-0.03em;line-height:0.88}
.f-mono{font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;font:600 11px/1.1 'JetBrains Mono',ui-monospace,monospace;text-transform:uppercase;letter-spacing:.04em}
.tile{position:relative;overflow:hidden;display:block;width:100%}
.tile img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 22%;display:block}
.mono-fb{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:rgba(255,255,255,.94)}
.rank{position:absolute;top:0;left:0;z-index:3;background:#0a0a0e;color:#fff;font-variant-numeric:tabular-nums;line-height:1}
.cnt{position:absolute;top:0;right:0;z-index:3;font-variant-numeric:tabular-nums;line-height:1}
.scrim{position:absolute;left:0;right:0;bottom:0;height:66%;background:linear-gradient(to top,rgba(6,6,10,.94) 0%,rgba(6,6,10,.62) 36%,rgba(6,6,10,.16) 68%,rgba(6,6,10,0) 100%);pointer-events:none}
.cap{position:absolute;left:0;right:0;bottom:0;z-index:2;color:#fff;text-shadow:0 2px 12px rgba(0,0,0,.92)}
.nm{display:block;word-break:break-word}
.meta{display:flex;flex-wrap:wrap;gap:6px;margin-top:5px;font:500 11px/1.1 'JetBrains Mono',ui-monospace,monospace;text-transform:uppercase;letter-spacing:.06em;opacity:.88}
.rule-sm{display:block;width:44px;height:5px;margin-bottom:7px}
.ghost{position:absolute;right:18px;top:50%;transform:translateY(-50%);z-index:1;color:transparent;-webkit-text-stroke:2px rgba(255,255,255,.38);pointer-events:none;font-size:120px;line-height:1}
.grid-co{display:grid;grid-template-columns:1fr;gap:12px}
.grid-main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.grid-under{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.grid-swiss{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3px}
.grid-riso{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px}
.grid-zine-top{display:grid;grid-template-columns:1fr;gap:20px;margin-bottom:24px}
.grid-zine-strip{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.ar-hero{aspect-ratio:16/10}.ar-lg{aspect-ratio:4/3}.ar-sq{aspect-ratio:1/1}
.riso-shell{display:grid;grid-template-columns:1fr}
.riso-spine{display:none}
@media(min-width:680px){
  .grid-co{grid-template-columns:repeat(2,minmax(0,1fr))}
  .grid-main{grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
  .grid-under{grid-template-columns:repeat(6,minmax(0,1fr));gap:8px}
  .grid-swiss{grid-template-columns:repeat(6,minmax(0,1fr))}
  .swiss-span2{grid-column:span 2;grid-row:span 2}
  .grid-riso{grid-template-columns:repeat(6,minmax(0,1fr))}
  .grid-zine-top{grid-template-columns:1.35fr 1fr;align-items:end}
  .grid-zine-strip{grid-template-columns:repeat(5,minmax(0,1fr))}
  .ar-hero{aspect-ratio:21/10}
  .riso-shell{grid-template-columns:42px 1fr}
  .riso-spine{display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:20px 0}
}
`;

function renderChips(chips: Array<{ k: 'GENRE' | 'SEARCH'; v: string }>, press: PosterPress, onSpot = false): string {
  if (!chips.length) return '';
  const bg = onSpot ? 'rgba(0,0,0,0.16)' : press.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
  const fg = onSpot ? contrastInk(press.spot1) : press.ink;
  const bd = onSpot ? 'rgba(0,0,0,0.28)' : press.isDark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.24)';
  return `<div class="chips">${chips
    .map(
      (c) =>
        `<span class="chip" style="background:${bg};color:${fg};border:1px solid ${bd}"><span style="opacity:.65">${escapeHtml(c.k)}:</span><strong>${escapeHtml(c.v)}</strong></span>`,
    )
    .join('')}</div>`;
}

function renderTile(
  t: ShareArtistPosterTile,
  size: 'hero' | 'lg' | 'md' | 'sm',
  press: PosterPress,
  theme: ArtistPosterThemeId,
  opts: { aspectClass?: string; extraClass?: string; showMeta?: boolean; accentRule?: boolean; ghostRank?: boolean; style?: string } = {},
): string {
  const isBig = size === 'hero' || size === 'lg';
  const useBrutal = theme === 'club' && size !== 'sm';
  const cls = `${opts.aspectClass ?? 'ar-sq'} ${opts.extraClass ?? ''}`;
  const rankPad = size === 'hero' ? 'padding:6px 12px;font-size:14px' : isBig ? 'padding:4px 10px;font-size:12px' : 'padding:3px 6px;font-size:11px';
  const cntPad = size === 'hero' ? 'padding:6px 14px;font-size:20px' : isBig ? 'padding:4px 10px;font-size:16px' : 'padding:2px 6px;font-size:12px';
  const nameSize = size === 'hero' ? (useBrutal ? '32px' : '44px') : size === 'lg' ? (useBrutal ? '20px' : '26px') : size === 'md' ? '18px' : '13px';
  const capPad = size === 'hero' ? 'padding:18px 20px' : isBig ? 'padding:12px 14px' : 'padding:8px';
  const initSize = size === 'hero' ? '72px' : isBig ? '48px' : '28px';

  const media = t.photo
    ? `<img src="${escapeHtml(t.photo)}" alt="${escapeHtml(t.name)}" loading="lazy">`
    : `<div class="mono-fb" style="background:hsl(${t.hue} 42% 28%)"><span class="f-poster" style="font-size:${initSize}">${escapeHtml(t.initials)}</span></div>`;

  const meta = opts.showMeta && (t.subtitle || t.genre)
    ? `<div class="meta">${t.subtitle ? `<span>${escapeHtml(t.subtitle)}</span>` : ''}${t.subtitle && t.genre ? `<span style="color:${press.spot2}">●</span>` : ''}${t.genre ? `<span>${escapeHtml(t.genre)}</span>` : ''}</div>`
    : '';

  return `<figure class="tile ${cls}" style="margin:0;background:${press.paper};${opts.style ?? ''}">${media}${
    opts.ghostRank ? `<span class="ghost f-poster" aria-hidden="true">${t.rank}</span>` : ''
  }<span class="rank ${useBrutal ? 'f-brutal' : 'f-poster'}" style="${rankPad}">${t.rank}</span><span class="cnt f-poster" style="background:${press.spot2};color:${contrastInk(press.spot2)};${cntPad}">${t.times}×</span><span class="scrim"></span><figcaption class="cap" style="${capPad}">${
    opts.accentRule ? `<span class="rule-sm" style="background:${press.spot2}"></span>` : ''
  }<span class="nm ${useBrutal ? 'f-brutal' : 'f-poster'}" style="font-size:${nameSize}">${escapeHtml(t.name)}</span>${meta}</figcaption></figure>`;
}

export function renderShareArtistsPage(v: ShareArtistsPageView): string {
  const { press, theme } = v;
  const sortLabel = sortHeadingLabel(v.sort);
  const chips = artistPosterHeaderChips({ genreLabel: v.genreLabel, q: v.searchQuery });
  const rule = press.isDark ? 'rgba(255,255,255,0.22)' : press.ink;
  const title = `${v.displayName}'s ${sortLabel} artists`;

  let body = '';
  if (!v.tiles.length) {
    body = `<div style="padding:48px 20px;text-align:center;border:2px solid ${rule};background:${press.paper};color:${press.inkMuted}" class="f-mono">No artists match this filter.</div>`;
  } else if (theme === 'swiss') {
    const gridInk = press.isDark ? '#f4f4f6' : press.ink;
    body = `<section style="background:${press.paper};border:3px solid ${gridInk};padding:14px"><div class="grid-swiss" style="background:${gridInk};border:3px solid ${gridInk}">` +
      `<div class="swiss-span2" style="background:${press.spot1};color:${contrastInk(press.spot1)};padding:18px;display:flex;flex-direction:column;justify-content:space-between">` +
      `<div class="f-mono" style="display:flex;justify-content:space-between;font-size:10px;text-transform:uppercase;letter-spacing:.18em;opacity:.85"><span>StubSets</span><span>Top ${v.tiles.length}</span></div>` +
      `<div style="margin:12px 0"><h1 class="f-brutal" style="margin:0;font-size:34px">${escapeHtml(sortLabel)}</h1>${v.genreLabel ? `<div class="f-serif" style="font-size:24px;margin-top:6px">${escapeHtml(v.genreLabel)}</div>` : ''}</div>` +
      `${chips.length ? `<div style="padding-top:8px;border-top:1px solid rgba(0,0,0,.22)">${renderChips(chips, press, true)}</div>` : ''}</div>` +
      (v.tiles[0] ? renderTile(v.tiles[0], 'lg', press, theme, { extraClass: 'swiss-span2', showMeta: true, accentRule: true }) : '') +
      (v.tiles[1] ? renderTile(v.tiles[1], 'lg', press, theme, { extraClass: 'swiss-span2', showMeta: true }) : '') +
      v.tiles.slice(2).map((t) => renderTile(t, 'sm', press, theme)).join('') +
      (v.tiles.length >= 10
        ? `<div style="grid-column:span 2;background:${press.paper};color:${press.ink};padding:14px;display:flex;flex-direction:column;justify-content:space-between"><span class="f-mono" style="font-size:10px;color:${press.spot2};text-transform:uppercase;letter-spacing:.18em">Archive proof</span><span class="f-poster" style="font-size:28px">${v.totalMatching} ${v.totalMatching === 1 ? 'act' : 'acts'}</span><span class="f-mono" style="font-size:10px;color:${press.inkMuted}">STUBSETS.COM</span></div>`
        : '') +
      `</div></section>`;
  } else if (theme === 'riso') {
    const layout = placeTiles(v.tiles.length, 6);
    body = `<section style="background:${press.paper};color:${press.ink};border:2px solid ${rule};overflow:hidden">` +
      `<div class="f-mono" style="background:${press.spot1};color:${contrastInk(press.spot1)};padding:8px 16px;display:flex;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.14em"><span>◆ ${escapeHtml(sortLabel)}${v.genreLabel ? ` // ${escapeHtml(v.genreLabel)}` : ''}${v.searchQuery?.trim() ? ` // “${escapeHtml(v.searchQuery.trim())}”` : ''}</span><span>Ed. ${v.tiles.length}/${v.totalMatching}</span></div>` +
      `<div class="riso-shell"><div class="riso-spine" style="border-right:2px solid ${rule};color:${press.inkMuted}"><span class="f-mono" style="writing-mode:vertical-rl;transform:rotate(180deg);font-size:10px;letter-spacing:.22em;text-transform:uppercase">StubSets // ${escapeHtml(sortLabel)}</span><span style="width:10px;height:10px;background:${press.spot2};display:block"></span><span class="f-mono" style="writing-mode:vertical-rl;transform:rotate(180deg);font-size:10px;letter-spacing:.22em;text-transform:uppercase">${escapeHtml(v.yearSpan || 'Archive')}</span></div>` +
      `<div style="padding:20px"><div style="display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px;padding-bottom:14px;border-bottom:2px solid ${rule};margin-bottom:16px"><div><h1 class="f-poster" style="margin:0;font-size:48px">${escapeHtml(sortLabel)}<span style="color:${press.spot2}">.</span></h1>${chips.length ? `<div style="margin-top:8px">${renderChips(chips, press)}</div>` : ''}</div><div style="text-align:right"><div class="f-mono" style="font-size:10px;color:${press.inkMuted};text-transform:uppercase;letter-spacing:.18em">Print run</div><div class="f-poster" style="font-size:34px;color:${press.spot2}">Top ${v.tiles.length}</div></div></div>` +
      `<div class="grid-riso" style="background:${rule};border:2px solid ${rule}">${layout.tiles
        .map((p) => {
          const t = v.tiles[p.index];
          const sz = p.span >= 3 ? 'hero' : p.span === 2 ? 'lg' : 'sm';
          return renderTile(t, sz, press, theme, { showMeta: p.index === 0, accentRule: p.index === 0, style: `grid-column:${p.col} / span ${p.span};grid-row:${p.row} / span ${p.span}` });
        })
        .join('')}</div>` +
      `<div class="f-mono" style="margin-top:14px;font-size:11px;color:${press.inkMuted}">⊕ Risograph proof · STUBSETS.COM</div></div></div></section>`;
  } else if (theme === 'zine') {
    const matBg = press.isDark ? '#f4efe6' : '#131117';
    body = `<section style="position:relative;overflow:hidden;background:${press.paper};color:${press.ink};border:2px solid ${rule};padding:24px">` +
      `<div class="f-poster" aria-hidden="true" style="position:absolute;left:0;right:0;top:-4px;text-align:center;font-size:110px;color:transparent;-webkit-text-stroke:1.25px ${press.ink};opacity:.16;pointer-events:none;white-space:nowrap;overflow:hidden">${escapeHtml(sortLabel)}</div>` +
      `<div style="position:relative;z-index:2;display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px;margin-bottom:20px"><div><span class="f-mono" style="display:inline-block;padding:3px 10px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.18em;background:${press.spot2};color:${contrastInk(press.spot2)};margin-bottom:8px">Zine edition · Top ${v.tiles.length}</span><div style="display:flex;flex-wrap:wrap;align-items:baseline;gap:12px"><h1 class="f-poster" style="margin:0;font-size:48px">${escapeHtml(sortLabel)}</h1>${v.genreLabel ? `<span class="f-serif" style="font-size:28px;color:${press.spot1}">${escapeHtml(v.genreLabel)}</span>` : ''}</div>${chips.length ? `<div style="margin-top:8px">${renderChips(chips, press)}</div>` : ''}</div><div class="f-mono" style="text-align:right;font-size:12px;color:${press.inkMuted}">${v.yearSpan ? `<div>${escapeHtml(v.yearSpan)}</div>` : ''}<div style="font-weight:700;color:${press.ink}">${v.totalMatching} ${v.totalMatching === 1 ? 'artist' : 'artists'}</div></div></div>` +
      `<div class="grid-zine-top" style="position:relative;z-index:2">` +
      (v.tiles[0] ? `<div style="padding:8px;background:${matBg};box-shadow:8px 8px 0 ${press.spot2}">${renderTile(v.tiles[0], 'hero', press, theme, { aspectClass: 'ar-lg', showMeta: true, accentRule: true })}</div>` : '') +
      (v.tiles[1] ? `<div style="padding:8px;background:${matBg};box-shadow:8px 8px 0 ${press.spot1}">${renderTile(v.tiles[1], 'lg', press, theme, { showMeta: true })}</div>` : '') +
      `</div>` +
      (v.tiles.length > 2
        ? `<div style="position:relative;z-index:2;padding-top:18px;border-top:2px dashed ${rule}"><div class="grid-zine-strip">${v.tiles
            .slice(2)
            .map((t) => `<div style="padding:4px;background:${matBg};box-shadow:4px 4px 0 rgba(0,0,0,.38)">${renderTile(t, 'sm', press, theme)}</div>`)
            .join('')}</div></div>`
        : '') +
      `<div class="f-mono" style="position:relative;z-index:2;margin-top:20px;padding-top:12px;border-top:1px solid ${rule};display:flex;justify-content:space-between;font-size:11px;color:${press.inkMuted}"><span>STUBSETS // PERSONAL LIVE ARCHIVE</span><span>STUBSETS.COM</span></div></section>`;
  } else {
    const isClub = theme === 'club';
    const band = (label: string, bg: string, fg: string) =>
      isClub ? `<div class="f-brutal" style="background:${bg};color:${fg};padding:5px 12px;font-size:12px;margin-bottom:6px;letter-spacing:.06em">${label}</div>` : '';
    const hero = v.tiles[0];
    const co = v.tiles.slice(1, 3);
    const main = v.tiles.slice(3, 7);
    const under = v.tiles.slice(7, 13);

    body = `<section style="background:${press.paper};color:${press.ink};border:${isClub ? `4px solid ${press.spot1}` : `2px solid ${rule}`};padding:22px">` +
      (!isClub
        ? `<div class="f-mono" style="display:flex;justify-content:space-between;font-size:10px;text-transform:uppercase;letter-spacing:.2em;padding-bottom:10px;margin-bottom:14px;border-bottom:1px solid ${rule};color:${press.inkMuted}"><span>StubSets · Archive edition</span><span>${v.tiles.length} of ${v.totalMatching} ${v.totalMatching === 1 ? 'act' : 'acts'}</span></div>`
        : '') +
      `<div style="display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px;padding-bottom:16px;${isClub ? `border-bottom:4px solid ${press.ink};margin-bottom:12px` : ''}"><div><h1 class="${isClub ? 'f-brutal' : 'f-poster'}" style="margin:0;font-size:${isClub ? '40px' : '54px'}">${escapeHtml(sortLabel)}</h1>${!isClub && v.genreLabel ? `<div class="f-serif" style="font-size:32px;color:${press.spot2};margin-top:4px">${escapeHtml(v.genreLabel)}</div>` : ''}</div>${
        isClub
          ? v.genreLabel
            ? `<div class="f-poster" style="background:${press.spot2};color:${contrastInk(press.spot2)};padding:6px 12px;font-size:26px">${escapeHtml(v.genreLabel)}</div>`
            : ''
          : `<div style="display:flex;flex-direction:column;align-items:flex-end;gap:8px">${renderChips(chips, press)}${v.yearSpan ? `<div class="f-mono" style="font-size:11px;color:${press.inkMuted}">${escapeHtml(v.yearSpan)}</div>` : ''}</div>`
      }</div>` +
      (isClub
        ? `<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:14px">${renderChips(chips, press)}<span class="f-mono" style="font-size:12px;font-weight:700;color:${press.spot1}">${v.tiles.length} / ${v.totalMatching} LIVE ACTS</span></div>`
        : '') +
      (hero ? `<div style="margin-bottom:12px">${band('HEADLINER', press.spot1, contrastInk(press.spot1))}${renderTile(hero, 'hero', press, theme, { aspectClass: 'ar-hero', showMeta: true, accentRule: true, ghostRank: !isClub })}</div>` : '') +
      (co.length ? `<div style="margin-bottom:12px">${band('CO-HEADLINERS', press.ink, press.paper)}<div class="grid-co">${co.map((t) => renderTile(t, 'lg', press, theme, { aspectClass: 'ar-lg', showMeta: true })).join('')}</div></div>` : '') +
      (main.length ? `<div style="margin-bottom:10px">${band('MAIN BILL', press.spot2, contrastInk(press.spot2))}<div class="grid-main">${main.map((t) => renderTile(t, 'md', press, theme)).join('')}</div></div>` : '') +
      (under.length ? `<div class="grid-under">${under.map((t) => renderTile(t, 'sm', press, theme)).join('')}</div>` : '') +
      `<div class="f-mono" style="margin-top:18px;padding-top:12px;border-top:${isClub ? `2px solid ${press.ink}` : `1px solid ${rule}`};display:flex;justify-content:space-between;font-size:11px;color:${isClub ? press.ink : press.inkMuted}"><span>${isClub ? 'STUBSETS.COM' : 'VERIFIED LIVE ARCHIVE · STUBSETS.COM'}</span>${v.yearSpan ? `<span>${escapeHtml(v.yearSpan)}</span>` : ''}</div></section>`;
  }

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body style="background:${press.paper};color:${press.ink}"><div class="wrap"><div class="topbar"><span>${escapeHtml(v.displayName)}’s concert archive</span><a href="${escapeHtml(v.backHref)}">← Full history</a></div>${body}</div></body></html>`;
}
