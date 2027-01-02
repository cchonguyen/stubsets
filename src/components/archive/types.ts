import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { sharedCanonicalArtistsOnce } from '../../services/lineupApi';
import type { SourceType } from '../../server/lineup/types';
import { normalizeName } from '../../server/lineup/normalizeName';
import { isModifiedClick, rememberManageSearch } from '../../services/manageNav';

// Global Archive shared types, options, and small pure helpers.

export type ArchiveSection = 'artists' | 'photos' | 'lookalikes' | 'series' | 'brands' | 'genres' | 'editions' | 'lookups' | 'changes';
export type EditionStatus = 'all' | 'verified' | 'provisional' | 'draft';
export type PortraitFilter = 'all' | 'ready' | 'missing' | 'failed' | 'manual' | 'suppressed' | 'no_mbid';

export const PORTRAIT_FILTER_OPTIONS: Array<{ value: PortraitFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'ready', label: 'Ready' },
  { value: 'missing', label: 'Missing' },
  { value: 'failed', label: 'Failed' },
  { value: 'manual', label: 'Manual' },
  { value: 'suppressed', label: 'Suppressed' },
  { value: 'no_mbid', label: 'No MBID' },
];

// An edition's status in words. 'confirmed' is the legacy name for verified.
export function editionStatusWords(status: string): string {
  if (status === 'verified' || status === 'confirmed') return 'Verified';
  if (status === 'provisional') return 'Provisional (not yet checked)';
  return 'Draft (owner only)';
}

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const field = 'min-h-11 sm:min-h-9 rounded-control border border-line-strong bg-surface-1 px-2.5 py-1.5 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none';

export const SOURCE_PRIORITY_OPTIONS: SourceType[] = [
  'promoter',
  'clashfinder',
  'wayback',
  'ticketmaster',
  'setlistfm',
  'musicbrainz',
  'discovered',
  'email',
  'user',
];

export const parseAliasText = (raw: string): string[] =>
  raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

// Opens an edition or series row in place (back returns to the list); a modified click opens a new tab.
export function openEditionLink(ev: React.MouseEvent<HTMLAnchorElement>, url: string) {
  if (isModifiedClick(ev)) return;
  ev.preventDefault();
  window.history.pushState({ fromManageList: true }, '', url);
  rememberManageSearch(new URL(url, window.location.origin).search);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

// Cached canonical artist key+name lookup for Brands & Series autocomplete (30-min persistent cache).
export function useCanonicalArtistLookup() {
  const [list, setList] = useState<Array<{ key: string; name: string }>>([]);
  useEffect(() => {
    let alive = true;
    void sharedCanonicalArtistsOnce().then((rows) => {
      if (alive) setList(rows);
    });
    return () => {
      alive = false;
    };
  }, []);
  const byKey = useMemo(() => new Map(list.map((a) => [a.key, a.name])), [list]);
  const byName = useMemo(() => new Map(list.map((a) => [a.name.toLowerCase(), a.key])), [list]);
  const names = useMemo(() => list.map((a) => a.name), [list]);
  const labelOf = useCallback((key: string) => byKey.get(key) ?? key, [byKey]);
  const keyOf = useCallback((raw: string) => byName.get(raw.trim().toLowerCase()) ?? normalizeName(raw), [byName]);
  return { names, labelOf, keyOf };
}
