// Pure view-model and URL/filter helpers for Explore > Artists > Photos poster studio.
// Browser- and Worker-safe: zero React, zero DOM, zero Node imports.

import { ARTIST_SORTS, type ArtistSort } from './artists';
import { POSTER_PRESSES, type PosterPressId } from '../shared/posterPresses';
import { tileCount } from './rankingTiles';
import { hasGenreUnder, type ArtistGenres } from './genres';
import { genreKey, shareGroup } from '../server/events/genreVocabulary';
import type { GenreVocabulary } from '../server/events/genreTypes';

export type ArtistPosterThemeId = 'editorial' | 'swiss' | 'club' | 'riso' | 'zine';

export interface ArtistPosterThemeDef {
  id: ArtistPosterThemeId;
  label: string;
  blurb: string;
}

export const ARTIST_POSTER_THEMES: readonly ArtistPosterThemeDef[] = [
  { id: 'editorial', label: 'Editorial Cover', blurb: 'Condensed caps + italic serif masthead & cinema hero' },
  { id: 'swiss', label: 'Swiss Monolith', blurb: 'Heavy 3px grid with interlocked 2×2 title cell' },
  { id: 'club', label: 'Club Flyer', blurb: 'Wide block type, highlighter bands & pyramid bill' },
  { id: 'riso', label: 'Riso Broadsheet', blurb: 'Ticker banner, archival spine & asymmetric mosaic' },
  { id: 'zine', label: 'Zine Collage', blurb: 'Outlined watermark, halftone & offset hero mats' },
];

const THEME_IDS = new Set<string>(ARTIST_POSTER_THEMES.map((t) => t.id));
const PRESS_IDS = new Set<string>(POSTER_PRESSES.map((p) => p.id));
const SORT_IDS = new Set<string>(ARTIST_SORTS.map((s) => s.value));

export const DEFAULT_ARTIST_POSTER_THEME: ArtistPosterThemeId = 'editorial';
export const DEFAULT_ARTIST_POSTER_PRESS: PosterPressId = 'stubsets_native';

export function parseArtistPosterTheme(raw?: string | null): ArtistPosterThemeId {
  return raw && THEME_IDS.has(raw) ? (raw as ArtistPosterThemeId) : DEFAULT_ARTIST_POSTER_THEME;
}

export function parseArtistPosterPress(raw?: string | null): PosterPressId {
  return raw && PRESS_IDS.has(raw) ? (raw as PosterPressId) : DEFAULT_ARTIST_POSTER_PRESS;
}

export function parseArtistSort(raw?: string | null): ArtistSort {
  return raw && SORT_IDS.has(raw) ? (raw as ArtistSort) : 'most';
}

/** Number of artist tiles shown for a given poster theme and available artist count. */
export function artistPosterCount(theme: ArtistPosterThemeId, available: number): number {
  const n = Math.max(0, Math.floor(available));
  if (theme === 'swiss' || theme === 'zine') return Math.min(n, 12);
  if (theme === 'riso') return tileCount(n);
  return Math.min(n, 13);
}

/** High-contrast foreground ink (`#0d0c11` or `#ffffff`) for a hex background color. */
export function contrastInk(hex: string): '#0d0c11' | '#ffffff' {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? [...clean].map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return r * 0.299 + g * 0.587 + b * 0.114 > 155 ? '#0d0c11' : '#ffffff';
}

/** Deterministic monogram hue for fallback tiles (Worker-safe mirror of portraits.ts). */
export function posterArtistHue(key: string): number {
  return [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
}

/** Deterministic 1–2 character initials for fallback tiles (Worker-safe mirror of portraits.ts). */
export function posterArtistInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const stripped = trimmed.replace(/^(?:the|dj)\s+(?=\S)/i, '');
  const tokens = stripped
    .split(/[\s&+]+/)
    .filter((w) => /\p{L}|\p{N}/u.test(w))
    .slice(0, 2)
    .map((w) => [...w.replace(/[^\p{L}\p{N}]/gu, '')][0] ?? '')
    .join('')
    .toUpperCase();
  return tokens || '?';
}

export interface ArtistPosterParams {
  theme: ArtistPosterThemeId;
  press: PosterPressId;
  sort: ArtistSort;
  genre: string;
  q: string;
}

export function serializeArtistPosterParams(
  params: ArtistPosterParams,
  opts: { includeView?: boolean; includeMode?: boolean; alwaysIncludeStyle?: boolean } = {},
): string {
  const p = new URLSearchParams();
  if (opts.includeView) p.set('view', 'artists');
  if (opts.includeMode) p.set('mode', 'photos');
  if (opts.alwaysIncludeStyle || params.theme !== DEFAULT_ARTIST_POSTER_THEME) p.set('theme', params.theme);
  if (opts.alwaysIncludeStyle || params.press !== DEFAULT_ARTIST_POSTER_PRESS) p.set('press', params.press);
  if (params.sort !== 'most') p.set('sort', params.sort);
  if (params.genre) p.set('genre', params.genre);
  const q = params.q.trim();
  if (q) p.set('q', q);
  return p.toString();
}

export function parseArtistPosterUrl(search: string): Partial<ArtistPosterParams & { mode: 'compact' | 'detailed' | 'photos' }> {
  const p = new URLSearchParams(search);
  const out: Partial<ArtistPosterParams & { mode: 'compact' | 'detailed' | 'photos' }> = {};
  const mode = p.get('mode');
  if (mode === 'compact' || mode === 'detailed' || mode === 'photos') out.mode = mode;
  const theme = p.get('theme');
  if (theme && THEME_IDS.has(theme)) out.theme = theme as ArtistPosterThemeId;
  const press = p.get('press');
  if (press && PRESS_IDS.has(press)) out.press = press as PosterPressId;
  const sort = p.get('sort');
  if (sort && SORT_IDS.has(sort)) out.sort = sort as ArtistSort;
  const genre = p.get('genre');
  if (genre) out.genre = genre;
  const q = p.get('q');
  if (q !== null && q.trim()) out.q = q.trim();
  return out;
}

/** Header parameter chips for active filters ONLY. Never emits a redundant `ORDER` chip. */
export function artistPosterHeaderChips(params: { genreLabel?: string; q?: string }): Array<{ k: 'GENRE' | 'SEARCH'; v: string }> {
  const chips: Array<{ k: 'GENRE' | 'SEARCH'; v: string }> = [];
  const genre = params.genreLabel?.trim();
  if (genre) chips.push({ k: 'GENRE', v: genre });
  const q = params.q?.trim();
  if (q) chips.push({ k: 'SEARCH', v: `“${q}”` });
  return chips;
}

export function sortHeadingLabel(sort: ArtistSort): string {
  return ARTIST_SORTS.find((s) => s.value === sort)?.label ?? 'Most seen';
}

const slugify = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');

export function artistPosterFileName(params: { sort: ArtistSort; genreLabel?: string; q?: string; theme: ArtistPosterThemeId }): string {
  const parts = ['stubsets-artists', slugify(sortHeadingLabel(params.sort))];
  if (params.genreLabel?.trim()) parts.push(slugify(params.genreLabel));
  if (params.q?.trim()) parts.push(slugify(params.q));
  parts.push(params.theme);
  return `${parts.filter(Boolean).join('-')}.png`;
}

// Genre filter prefix helpers shared by ArtistsView and the public /s/<code>/artists route.
export const GENRE_GROUP_PREFIX = 'g:';
export const GENRE_FAMILY_PREFIX = 'f:';
export const GENRE_UMBRELLA_PREFIX = 'u:';
export const GENRE_STYLE_PREFIX = 's:';

export function matchesArtistGenre(g: ArtistGenres | undefined, picked: string, vocab: GenreVocabulary | undefined): boolean {
  if (!picked) return true;
  if (picked.startsWith(GENRE_UMBRELLA_PREFIX)) return hasGenreUnder(g, picked.slice(GENRE_UMBRELLA_PREFIX.length), vocab);
  if (picked.startsWith(GENRE_STYLE_PREFIX)) return (g?.genres ?? []).some((x) => genreKey(x.style) === picked.slice(GENRE_STYLE_PREFIX.length));
  if (picked.startsWith(GENRE_FAMILY_PREFIX)) return (g?.genres ?? []).some((x) => x.family === picked.slice(GENRE_FAMILY_PREFIX.length));
  if (picked.startsWith(GENRE_GROUP_PREFIX)) return (g?.genres ?? []).some((x) => shareGroup(x) === picked.slice(GENRE_GROUP_PREFIX.length));
  return (g?.genres ?? []).some((x) => shareGroup(x) === picked || genreKey(x.style) === genreKey(picked));
}

export function artistGenreLabel(
  picked: string,
  umbrellas: ReadonlyArray<readonly [string, string]>,
  styles: ReadonlyArray<readonly [string, string]>,
): string {
  if (!picked) return '';
  if (picked.startsWith(GENRE_UMBRELLA_PREFIX)) {
    const key = picked.slice(GENRE_UMBRELLA_PREFIX.length);
    return umbrellas.find(([k]) => k === key)?.[1] ?? key;
  }
  if (picked.startsWith(GENRE_STYLE_PREFIX)) {
    const key = picked.slice(GENRE_STYLE_PREFIX.length);
    return styles.find(([k]) => k === key)?.[1] ?? key;
  }
  if (picked.startsWith(GENRE_FAMILY_PREFIX)) return picked.slice(GENRE_FAMILY_PREFIX.length);
  if (picked.startsWith(GENRE_GROUP_PREFIX)) return picked.slice(GENRE_GROUP_PREFIX.length);
  return picked;
}
