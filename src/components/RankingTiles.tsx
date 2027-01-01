import type { CSSProperties } from 'react';
import type { ArtistSort, ArtistSummary } from '../services/artists';
import type { ArtistGenres } from '../services/genres';
import { topStyles } from '../services/genres';
import type { PosterPress } from '../services/gigPoster';
import { resolveArtistPortraits, type MemberPortraitsResponse } from '../services/portraits';
import { placeTiles } from '../services/rankingTiles';
import {
  artistPosterCount,
  artistPosterHeaderChips,
  contrastInk,
  sortHeadingLabel,
  type ArtistPosterThemeId,
} from '../services/artistPoster';

export interface RankingTilesProps {
  /** Already filtered and sorted by the active `sort`. */
  artists: ArtistSummary[];
  totalMatching?: number;
  sort?: ArtistSort;
  genreLabel?: string;
  searchQuery?: string;
  theme?: ArtistPosterThemeId;
  press: PosterPress;
  portraits?: MemberPortraitsResponse;
  genres?: Map<string, ArtistGenres>;
  onOpenArtist: (key: string) => void;
}

const FONT_POSTER = 'var(--font-poster)';
const FONT_SERIF = 'var(--font-display)';
const FONT_BRUTAL = "'Rubik Mono One', 'Plus Jakarta Sans', Impact, sans-serif";
const EDITORIAL_SCRIM =
  'linear-gradient(to top, rgba(6,6,10,0.94) 0%, rgba(6,6,10,0.62) 36%, rgba(6,6,10,0.16) 68%, rgba(6,6,10,0) 100%)';

const subtitleFor = (a: ArtistSummary, sort: ArtistSort): string => {
  if (sort === 'recent' && a.lastYear) return `LAST ${a.lastYear}`;
  if (sort === 'first' && a.firstYear) return `FIRST ${a.firstYear}`;
  if (a.firstYear && a.lastYear) return a.firstYear === a.lastYear ? String(a.firstYear) : `${a.firstYear}–${a.lastYear}`;
  return '';
};

const BARCODE_WIDTHS = [3, 1, 2, 1, 4, 2, 1, 3, 2, 1, 2, 4, 1, 2, 1, 3, 1, 2, 2, 1, 4, 1, 2];

function Barcode({ color }: { color: string }) {
  let x = 0;
  return (
    <svg width="110" height="22" viewBox="0 0 110 22" aria-hidden="true" className="shrink-0 opacity-85">
      {BARCODE_WIDTHS.map((w, i) => {
        const cur = x;
        x += w * 1.9 + 1.6;
        return i % 2 === 0 ? <rect key={i} x={cur} y={0} width={w * 1.9} height={22} fill={color} /> : null;
      })}
    </svg>
  );
}

function FilterChips({
  chips,
  press,
  onSpot = false,
  alignEnd = false,
}: {
  chips: Array<{ k: 'GENRE' | 'SEARCH'; v: string }>;
  press: PosterPress;
  onSpot?: boolean;
  alignEnd?: boolean;
}) {
  if (!chips.length) return null;
  const bg = onSpot ? 'rgba(0,0,0,0.16)' : press.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
  const fg = onSpot ? contrastInk(press.spot1) : press.ink;
  const bd = onSpot ? 'rgba(0,0,0,0.28)' : press.isDark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.24)';
  return (
    <div className={`flex flex-wrap gap-1.5 ${alignEnd ? 'sm:justify-end' : ''}`}>
      {chips.map((c) => (
        <span
          key={c.k}
          className="inline-flex items-center gap-1 px-2 py-0.5 font-mono text-[11px] uppercase tracking-wide"
          style={{ background: bg, color: fg, border: `1px solid ${bd}` }}
        >
          <span className="opacity-65">{c.k}:</span>
          <strong className="font-semibold">{c.v}</strong>
        </span>
      ))}
    </div>
  );
}

interface TileProps {
  artist: ArtistSummary;
  rank: number;
  size: 'hero' | 'lg' | 'md' | 'sm';
  aspectClass?: string;
  className?: string;
  style?: CSSProperties;
  sort: ArtistSort;
  theme: ArtistPosterThemeId;
  press: PosterPress;
  portraits?: MemberPortraitsResponse;
  genreName?: string;
  showMeta?: boolean;
  accentRule?: boolean;
  ghostRank?: boolean;
  onOpenArtist: (key: string) => void;
}

function PosterTile({
  artist: a,
  rank,
  size,
  aspectClass = 'aspect-square',
  className = '',
  style,
  sort,
  theme,
  press,
  portraits,
  genreName,
  showMeta = false,
  accentRule = false,
  ghostRank = false,
  onOpenArtist,
}: TileProps) {
  const isBig = size === 'hero' || size === 'lg';
  const resolved = resolveArtistPortraits({ key: a.key, name: a.name }, portraits, { size: 256 });
  const item = resolved.mode === 'single' ? resolved.items[0] : undefined;
  // Rule: big tiles only show the large sharp photo; one-cell tiles may use the small portrait.
  const src = item?.urlLg ?? (isBig ? undefined : item?.url);
  const sub = subtitleFor(a, sort);
  const useBrutal = theme === 'club' && size !== 'sm';
  const rankFont = useBrutal ? FONT_BRUTAL : FONT_POSTER;
  const nameFont = useBrutal ? FONT_BRUTAL : FONT_POSTER;
  const rankSize = size === 'hero' ? 'px-3 py-1.5 text-sm' : isBig ? 'px-2.5 py-1 text-xs' : 'px-1.5 py-1 text-[11px]';
  const countSize = size === 'hero' ? 'px-3.5 py-1.5 text-xl' : isBig ? 'px-2.5 py-1 text-base' : 'px-1.5 py-0.5 text-xs';
  const nameSize =
    size === 'hero'
      ? useBrutal
        ? 'text-2xl sm:text-5xl'
        : 'text-4xl sm:text-6xl'
      : size === 'lg'
        ? useBrutal
          ? 'text-lg sm:text-2xl'
          : 'text-2xl sm:text-3xl'
        : size === 'md'
          ? useBrutal
            ? 'text-xs sm:text-sm'
            : 'text-base sm:text-xl'
          : 'text-xs sm:text-sm';
  const padBottom = size === 'hero' ? 'p-4 sm:p-6' : isBig ? 'p-3' : 'p-2';

  return (
    <button
      type="button"
      onClick={() => onOpenArtist(a.key)}
      style={{ background: press.paper, ...style }}
      aria-label={`${rank} ${a.name}, seen ${a.events.length} ${a.events.length === 1 ? 'time' : 'times'}`}
      className={`group relative block w-full overflow-hidden text-left focus-visible:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-page ${aspectClass} ${className}`}
    >
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-[1.04]"
          style={{ objectPosition: '50% 22%' }}
        />
      ) : (
        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center"
          style={{ background: `hsl(${item?.hue ?? 260} 42% 28%)` }}
        >
          <span
            className={`leading-none text-white/95 ${size === 'hero' ? 'text-7xl' : isBig ? 'text-5xl' : 'text-3xl'}`}
            style={{ fontFamily: FONT_POSTER }}
          >
            {item?.initials ?? a.name.charAt(0).toUpperCase()}
          </span>
        </span>
      )}

      {ghostRank && (
        <span
          aria-hidden="true"
          className="pointer-events-none select-none absolute right-5 top-1/2 z-10 -translate-y-1/2 text-[96px] leading-none text-white/35 sm:text-[170px]"
          style={{
            fontFamily: FONT_POSTER,
            WebkitTextStroke: '2px rgba(255,255,255,0.42)',
            color: 'transparent',
          }}
        >
          {rank}
        </span>
      )}

      {/* Flush top-left rank tab (no '#', no leading '0') */}
      <span
        aria-hidden="true"
        className={`absolute left-0 top-0 z-20 leading-none tabular-nums ${rankSize}`}
        style={{ fontFamily: rankFont, background: '#0a0a0e', color: '#ffffff' }}
      >
        {rank}
      </span>

      {/* Flush top-right times-seen tab */}
      <span
        aria-hidden="true"
        className={`absolute right-0 top-0 z-20 leading-none tabular-nums ${countSize}`}
        style={{ fontFamily: FONT_POSTER, background: press.spot2, color: contrastInk(press.spot2) }}
      >
        {a.events.length}×
      </span>

      {/* Editorial Scrim */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 bottom-0 ${size === 'hero' ? 'h-3/5' : 'h-2/3'}`}
        style={{ background: EDITORIAL_SCRIM }}
      />

      {/* Bottom overlaid artist name */}
      <span className={`absolute inset-x-0 bottom-0 z-10 block ${padBottom}`}>
        {accentRule && (
          <span
            aria-hidden="true"
            className="mb-2 block h-1.5 w-12"
            style={{ background: press.spot2 }}
          />
        )}
        <span
          className={`block break-words uppercase leading-[0.9] text-white ${nameSize}`}
          style={{ fontFamily: nameFont, textShadow: '0 2px 14px rgba(0,0,0,0.9), 0 1px 2px rgba(0,0,0,0.95)' }}
        >
          {a.name}
        </span>
        {showMeta && (sub || genreName) && (
          <span
            className="mt-1.5 flex flex-wrap items-center gap-x-2 font-mono text-[11px] uppercase tracking-wider text-white/85"
            style={{ textShadow: '0 1px 8px rgba(0,0,0,0.9)' }}
          >
            {sub && <span>{sub}</span>}
            {sub && genreName && <span style={{ color: press.spot2 }}>●</span>}
            {genreName && <span>{genreName}</span>}
          </span>
        )}
      </span>
    </button>
  );
}

// Multi-theme full-color artist poster grid for Explore > Artists > Photos.
// Five distinct poster themes (editorial, swiss, club, riso, zine) paired with LiveArchive's 5 PosterPress palettes.
export function RankingTiles({
  artists,
  totalMatching = artists.length,
  sort = 'most',
  genreLabel = '',
  searchQuery = '',
  theme = 'editorial',
  press,
  portraits,
  genres,
  onOpenArtist,
}: RankingTilesProps) {
  const count = artistPosterCount(theme, artists.length);
  const shown = artists.slice(0, count);
  const sortLabel = sortHeadingLabel(sort);
  const chips = artistPosterHeaderChips({ genreLabel, q: searchQuery });
  const rule = press.isDark ? 'rgba(255,255,255,0.22)' : press.ink;
  const genreOf = (a: ArtistSummary) => {
    const g = genres?.get(a.key);
    return g?.genres.length ? topStyles(g, 1)[0] : undefined;
  };
  const yearSpan = (() => {
    const first = Math.min(...artists.flatMap((a) => (a.firstYear ? [a.firstYear] : [])));
    const last = Math.max(...artists.flatMap((a) => (a.lastYear ? [a.lastYear] : [])));
    if (!Number.isFinite(first) || !Number.isFinite(last)) return '';
    return first === last ? String(first) : `${first}–${last}`;
  })();

  if (!shown.length) return null;

  // ── 02. SWISS MONOLITH ───────────────────────────────────────────────
  if (theme === 'swiss') {
    const gridInk = press.isDark ? '#f4f4f6' : press.ink;
    return (
      <section aria-label={`${sortLabel} artist poster`} className="overflow-hidden p-3 sm:p-5" style={{ background: press.paper, border: `3px solid ${gridInk}` }}>
        <div className="grid grid-cols-2 gap-[3px] sm:grid-cols-6" style={{ background: gridInk, border: `3px solid ${gridInk}` }}>
          {/* Interlocked 2×2 Title Cell */}
          <div
            className="col-span-2 flex flex-col justify-between p-4 sm:col-span-2 sm:row-span-2 sm:p-5"
            style={{ background: press.spot1, color: contrastInk(press.spot1) }}
          >
            <div className="flex items-center justify-between font-mono text-[10px] font-semibold uppercase tracking-[0.2em] opacity-85">
              <span>StubSets</span>
              <span>Top {shown.length}</span>
            </div>
            <div className="my-3">
              <h2 className="m-0 break-words uppercase leading-[0.84] text-4xl sm:text-5xl" style={{ fontFamily: FONT_BRUTAL }}>
                {sortLabel}
              </h2>
              {genreLabel && (
                <div className="mt-1.5 text-2xl italic leading-tight sm:text-3xl" style={{ fontFamily: FONT_SERIF }}>
                  {genreLabel}
                </div>
              )}
            </div>
            {chips.length > 0 && (
              <div className="pt-2" style={{ borderTop: '1px solid rgba(0,0,0,0.22)' }}>
                <FilterChips chips={chips} press={press} onSpot />
              </div>
            )}
          </div>

          {shown[0] && (
            <PosterTile
              artist={shown[0]}
              rank={1}
              size="lg"
              className="col-span-2 sm:col-span-2 sm:row-span-2"
              sort={sort}
              theme={theme}
              press={press}
              portraits={portraits}
              genreName={genreOf(shown[0])}
              showMeta
              accentRule
              onOpenArtist={onOpenArtist}
            />
          )}
          {shown[1] && (
            <PosterTile
              artist={shown[1]}
              rank={2}
              size="lg"
              className="col-span-2 sm:col-span-2 sm:row-span-2"
              sort={sort}
              theme={theme}
              press={press}
              portraits={portraits}
              genreName={genreOf(shown[1])}
              showMeta
              onOpenArtist={onOpenArtist}
            />
          )}
          {shown.slice(2).map((a, i) => (
            <PosterTile
              key={a.key}
              artist={a}
              rank={i + 3}
              size="sm"
              sort={sort}
              theme={theme}
              press={press}
              portraits={portraits}
              onOpenArtist={onOpenArtist}
            />
          ))}
          {shown.length >= 10 && (
            <div className="col-span-2 flex flex-col justify-between p-3.5" style={{ background: press.paper, color: press.ink }}>
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em]" style={{ color: press.spot2 }}>
                Archive proof
              </span>
              <span className="my-1 text-3xl uppercase leading-none" style={{ fontFamily: FONT_POSTER }}>
                {totalMatching} {totalMatching === 1 ? 'act' : 'acts'}
              </span>
              <div className="flex items-end justify-between gap-2">
                <span className="font-mono text-[10px]" style={{ color: press.inkMuted }}>
                  STUBSETS.COM
                </span>
                <Barcode color={press.ink} />
              </div>
            </div>
          )}
        </div>
      </section>
    );
  }

  // ── 04. RISO BROADSHEET ──────────────────────────────────────────────
  if (theme === 'riso') {
    const wide = placeTiles(shown.length, 6);
    const narrow = placeTiles(shown.length, 2);
    return (
      <section aria-label={`${sortLabel} artist poster`} className="overflow-hidden border-2" style={{ background: press.paper, color: press.ink, borderColor: rule }}>
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.16em]"
          style={{ background: press.spot1, color: contrastInk(press.spot1) }}
        >
          <span>
            ◆ {sortLabel}
            {genreLabel ? ` // ${genreLabel}` : ''}
            {searchQuery.trim() ? ` // “${searchQuery.trim()}”` : ''}
          </span>
          <span>
            Ed. {shown.length}/{totalMatching}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[44px_1fr]">
          <div
            aria-hidden="true"
            className="hidden select-none flex-col items-center justify-between py-5 sm:flex"
            style={{ borderRight: `2px solid ${rule}`, color: press.inkMuted }}
          >
            <span className="font-mono text-[10px] uppercase tracking-[0.24em]" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>
              StubSets // {sortLabel}
            </span>
            <span className="h-3 w-3" style={{ background: press.spot2 }} />
            <span className="font-mono text-[10px] uppercase tracking-[0.24em]" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>
              {yearSpan || 'Archive'}
            </span>
          </div>

          <div className="space-y-4 p-4 sm:p-6">
            <div className="flex flex-wrap items-end justify-between gap-3 pb-3" style={{ borderBottom: `2px solid ${rule}` }}>
              <div className="space-y-2">
                <h2 className="m-0 text-5xl uppercase leading-[0.86] sm:text-6xl" style={{ fontFamily: FONT_POSTER }}>
                  {sortLabel}
                  <span style={{ color: press.spot2 }}>.</span>
                </h2>
                <FilterChips chips={chips} press={press} />
              </div>
              <div className="text-right">
                <div className="font-mono text-[10px] uppercase tracking-[0.2em]" style={{ color: press.inkMuted }}>
                  Print run
                </div>
                <div className="text-4xl uppercase leading-none" style={{ fontFamily: FONT_POSTER, color: press.spot2 }}>
                  Top {shown.length}
                </div>
              </div>
            </div>

            <div className="@container">
              <div
                className="grid grid-cols-2 gap-[2px] [grid-auto-rows:calc((100cqw-2px)/2)] min-[700px]:grid-cols-6 min-[700px]:[grid-auto-rows:calc((100cqw-10px)/6)]"
                style={{ background: rule, border: `2px solid ${rule}` }}
              >
                {wide.tiles.map((w) => {
                  const a = shown[w.index];
                  const n = narrow.tiles[w.index];
                  const sz = w.span >= 3 ? 'hero' : w.span === 2 ? 'lg' : 'sm';
                  return (
                    <PosterTile
                      key={a.key}
                      artist={a}
                      rank={w.index + 1}
                      size={sz}
                      aspectClass="h-full"
                      className="[grid-column:var(--gc2)] [grid-row:var(--gr2)] min-[700px]:[grid-column:var(--gc6)] min-[700px]:[grid-row:var(--gr6)]"
                      style={
                        {
                          '--gc2': `${n.col} / span ${n.span}`,
                          '--gr2': `${n.row} / span ${n.span}`,
                          '--gc6': `${w.col} / span ${w.span}`,
                          '--gr6': `${w.row} / span ${w.span}`,
                        } as CSSProperties
                      }
                      sort={sort}
                      theme={theme}
                      press={press}
                      portraits={portraits}
                      genreName={genreOf(a)}
                      showMeta={w.index === 0}
                      accentRule={w.index === 0}
                      onOpenArtist={onOpenArtist}
                    />
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="font-mono text-[11px]" style={{ color: press.inkMuted }}>
                ⊕ Risograph proof · STUBSETS.COM
              </span>
              <Barcode color={press.ink} />
            </div>
          </div>
        </div>
      </section>
    );
  }

  // ── 05. ZINE COLLAGE ─────────────────────────────────────────────────
  if (theme === 'zine') {
    const top2 = shown.slice(0, 2);
    const rest = shown.slice(2);
    const matBg = press.isDark ? '#f4efe6' : '#131117';
    return (
      <section
        aria-label={`${sortLabel} artist poster`}
        className="relative overflow-hidden border-2 p-5 sm:p-7"
        style={{ background: press.paper, color: press.ink, borderColor: rule }}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.06]"
          style={{ backgroundImage: `radial-gradient(${press.ink} 1.15px, transparent 1.15px)`, backgroundSize: '8px 8px' }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-x-0 -top-2 truncate text-center text-[84px] uppercase leading-none opacity-20 sm:text-[148px]"
          style={{ fontFamily: FONT_POSTER, WebkitTextStroke: `1.25px ${press.ink}`, color: 'transparent' }}
        >
          {sortLabel}
        </div>

        <div className="relative z-10 flex flex-wrap items-end justify-between gap-3 pb-6">
          <div className="space-y-2">
            <span
              className="inline-block px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-[0.2em]"
              style={{ background: press.spot2, color: contrastInk(press.spot2) }}
            >
              Zine edition · Top {shown.length}
            </span>
            <div className="flex flex-wrap items-baseline gap-x-3">
              <h2 className="m-0 text-5xl uppercase leading-[0.86] sm:text-6xl" style={{ fontFamily: FONT_POSTER }}>
                {sortLabel}
              </h2>
              {genreLabel && (
                <span className="text-2xl italic sm:text-4xl" style={{ fontFamily: FONT_SERIF, color: press.spot1 }}>
                  {genreLabel}
                </span>
              )}
            </div>
            <FilterChips chips={chips} press={press} />
          </div>
          <div className="text-right font-mono text-xs" style={{ color: press.inkMuted }}>
            {yearSpan && <div>{yearSpan}</div>}
            <div className="font-bold" style={{ color: press.ink }}>
              {totalMatching} {totalMatching === 1 ? 'artist' : 'artists'}
            </div>
          </div>
        </div>

        <div className="relative z-10 mb-7 grid grid-cols-1 items-end gap-6 sm:grid-cols-[1.35fr_1fr]">
          {top2[0] && (
            <div className="p-2" style={{ background: matBg, boxShadow: `8px 8px 0 ${press.spot2}` }}>
              <PosterTile
                artist={top2[0]}
                rank={1}
                size="hero"
                aspectClass="aspect-[4/3]"
                sort={sort}
                theme={theme}
                press={press}
                portraits={portraits}
                genreName={genreOf(top2[0])}
                showMeta
                accentRule
                onOpenArtist={onOpenArtist}
              />
            </div>
          )}
          {top2[1] && (
            <div className="p-2 sm:-mb-2" style={{ background: matBg, boxShadow: `8px 8px 0 ${press.spot1}` }}>
              <PosterTile
                artist={top2[1]}
                rank={2}
                size="lg"
                aspectClass="aspect-square"
                sort={sort}
                theme={theme}
                press={press}
                portraits={portraits}
                genreName={genreOf(top2[1])}
                showMeta
                onOpenArtist={onOpenArtist}
              />
            </div>
          )}
        </div>

        {rest.length > 0 && (
          <div className="relative z-10 pt-5" style={{ borderTop: `2px dashed ${rule}` }}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {rest.map((a, i) => (
                <div key={a.key} className="p-1" style={{ background: matBg, boxShadow: '4px 4px 0 rgba(0,0,0,0.38)' }}>
                  <PosterTile
                    artist={a}
                    rank={i + 3}
                    size="sm"
                    sort={sort}
                    theme={theme}
                    press={press}
                    portraits={portraits}
                    onOpenArtist={onOpenArtist}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="relative z-10 mt-6 flex flex-wrap items-center justify-between gap-2 pt-3 font-mono text-[11px]" style={{ borderTop: `1px solid ${rule}`, color: press.inkMuted }}>
          <span>STUBSETS // PERSONAL LIVE ARCHIVE</span>
          <Barcode color={press.ink} />
        </div>
      </section>
    );
  }

  // ── 01. EDITORIAL COVER & 03. CLUB FLYER ─────────────────────────────
  const isClub = theme === 'club';
  const hero = shown[0];
  const co = shown.slice(1, 3);
  const main = shown.slice(3, 7);
  const under = shown.slice(7, 13);

  return (
    <section
      aria-label={`${sortLabel} artist poster`}
      className={isClub ? 'border-4 p-4 sm:p-6' : 'border-2 p-4 sm:p-7'}
      style={{ background: press.paper, color: press.ink, borderColor: isClub ? press.spot1 : rule }}
    >
      {!isClub && (
        <div
          className="mb-4 flex items-center justify-between pb-3 font-mono text-[10px] uppercase tracking-[0.22em]"
          style={{ borderBottom: `1px solid ${rule}`, color: press.inkMuted }}
        >
          <span>StubSets · Archive edition</span>
          <span>
            {shown.length} of {totalMatching} {totalMatching === 1 ? 'act' : 'acts'}
          </span>
        </div>
      )}

      <div
        className={`flex flex-wrap items-end justify-between gap-3 ${isClub ? 'mb-3 pb-3' : 'pb-5'}`}
        style={isClub ? { borderBottom: `4px solid ${press.ink}` } : undefined}
      >
        <div className="min-w-0">
          <h2
            className={`m-0 uppercase leading-[0.84] ${isClub ? 'text-4xl sm:text-6xl' : 'text-5xl sm:text-7xl'}`}
            style={{ fontFamily: isClub ? FONT_BRUTAL : FONT_POSTER }}
          >
            {sortLabel}
          </h2>
          {!isClub && genreLabel && (
            <div className="mt-1 text-3xl italic leading-tight sm:text-5xl" style={{ fontFamily: FONT_SERIF, color: press.spot2 }}>
              {genreLabel}
            </div>
          )}
        </div>

        {isClub ? (
          genreLabel ? (
            <div
              className="px-2.5 py-1 text-2xl uppercase leading-none sm:text-4xl"
              style={{ fontFamily: FONT_POSTER, background: press.spot2, color: contrastInk(press.spot2) }}
            >
              {genreLabel}
            </div>
          ) : null
        ) : (
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <FilterChips chips={chips} press={press} alignEnd />
            {yearSpan && (
              <div className="font-mono text-[11px] uppercase tracking-widest" style={{ color: press.inkMuted }}>
                {yearSpan}
              </div>
            )}
          </div>
        )}
      </div>

      {isClub && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <FilterChips chips={chips} press={press} />
          <span className="font-mono text-xs font-bold uppercase" style={{ color: press.spot1 }}>
            {shown.length} / {totalMatching} live acts
          </span>
        </div>
      )}

      {hero && (
        <div className="mb-3">
          {isClub && (
            <div
              className="mb-1.5 px-3 py-1 text-xs uppercase tracking-wider"
              style={{ fontFamily: FONT_BRUTAL, background: press.spot1, color: contrastInk(press.spot1) }}
            >
              Headliner
            </div>
          )}
          <PosterTile
            artist={hero}
            rank={1}
            size="hero"
            aspectClass="aspect-[16/10] sm:aspect-[21/10]"
            sort={sort}
            theme={theme}
            press={press}
            portraits={portraits}
            genreName={genreOf(hero)}
            showMeta
            accentRule
            ghostRank={!isClub}
            onOpenArtist={onOpenArtist}
          />
        </div>
      )}

      {co.length > 0 && (
        <div className="mb-3">
          {isClub && (
            <div
              className="mb-1.5 px-3 py-1 text-xs uppercase tracking-wider"
              style={{ fontFamily: FONT_BRUTAL, background: press.ink, color: press.paper }}
            >
              Co-headliners
            </div>
          )}
          <div className={`grid gap-2.5 sm:gap-3 ${co.length === 1 ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
            {co.map((a, i) => (
              <PosterTile
                key={a.key}
                artist={a}
                rank={i + 2}
                size="lg"
                aspectClass="aspect-[4/3]"
                sort={sort}
                theme={theme}
                press={press}
                portraits={portraits}
                genreName={genreOf(a)}
                showMeta
                onOpenArtist={onOpenArtist}
              />
            ))}
          </div>
        </div>
      )}

      {main.length > 0 && (
        <div className="mb-2.5">
          {isClub && (
            <div
              className="mb-1.5 px-3 py-1 text-xs uppercase tracking-wider"
              style={{ fontFamily: FONT_BRUTAL, background: press.spot2, color: contrastInk(press.spot2) }}
            >
              Main bill
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-2.5">
            {main.map((a, i) => (
              <PosterTile
                key={a.key}
                artist={a}
                rank={i + 4}
                size="md"
                sort={sort}
                theme={theme}
                press={press}
                portraits={portraits}
                onOpenArtist={onOpenArtist}
              />
            ))}
          </div>
        </div>
      )}

      {under.length > 0 && (
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6 sm:gap-2">
          {under.map((a, i) => (
            <PosterTile
              key={a.key}
              artist={a}
              rank={i + 8}
              size="sm"
              sort={sort}
              theme={theme}
              press={press}
              portraits={portraits}
              onOpenArtist={onOpenArtist}
            />
          ))}
        </div>
      )}

      <div
        className="mt-5 flex flex-wrap items-center justify-between gap-2 pt-3 font-mono text-[11px]"
        style={{ borderTop: `${isClub ? 2 : 1}px solid ${isClub ? press.ink : rule}`, color: isClub ? press.ink : press.inkMuted }}
      >
        <span>{isClub ? 'STUBSETS.COM' : 'VERIFIED LIVE ARCHIVE · STUBSETS.COM'}</span>
        {yearSpan && <span>{yearSpan}</span>}
      </div>
    </section>
  );
}
