// Every act that can have shared genres (docs/specs/canonical-genres.md, section 1).
// Once by key, first name wins: the shared lineup catalog (with its MusicBrainz
// IDs), then every act any member marked as seen (names only, through
// seen_act_names()), then the owner's own live artist records. Owner and system
// scope only: listSeenActNames refuses a member.

import { isCiphertext } from '../auth/vault';
import type { LineupStore } from '../lineup/store/types';

export interface UniverseArtist {
  key: string;
  name: string;
  mbid?: string;
}

export async function genreUniverse(store: LineupStore): Promise<UniverseArtist[]> {
  const [catalog, seen, entities] = await Promise.all([store.listArtists(), store.listSeenActNames(), store.listEntities()]);
  const byKey = new Map<string, UniverseArtist>();
  const add = (key: string, name: string, mbid?: string) => {
    const k = key.trim();
    const n = name.trim();
    if (!k || !n || byKey.has(k) || isCiphertext(n)) return;
    byKey.set(k, mbid ? { key: k, name: n, mbid } : { key: k, name: n });
  };
  for (const a of catalog) add(a.key, a.name, a.mbid);
  for (const s of seen) add(s.key, s.name);
  for (const e of entities) if (e.kind === 'artist' && !e.mergedIntoId) add(e.nameNormalized, e.name);
  return [...byKey.values()];
}

// Targeted lookup for specific artist keys: reads canonical_artists via getArtists(keys)
// first, and only falls back to seen_act_names / owner artist entities for missing keys.
export async function findUniverseArtists(store: LineupStore, keys: string[]): Promise<Map<string, UniverseArtist>> {
  const unique = [...new Set(keys.map((k) => k.trim()).filter(Boolean))];
  const byKey = new Map<string, UniverseArtist>();
  if (!unique.length) return byKey;
  const want = new Set(unique);
  const add = (key: string, name: string, mbid?: string) => {
    const k = key.trim();
    const n = name.trim();
    if (!k || !n || !want.has(k) || byKey.has(k) || isCiphertext(n)) return;
    byKey.set(k, mbid ? { key: k, name: n, mbid } : { key: k, name: n });
  };
  for (const a of await store.getArtists(unique)) add(a.key, a.name, a.mbid);
  if (byKey.size < want.size) {
    const [seen, entities] = await Promise.all([store.listSeenActNames(), store.listEntities()]);
    for (const s of seen) add(s.key, s.name);
    for (const e of entities) if (e.kind === 'artist' && !e.mergedIntoId) add(e.nameNormalized, e.name);
  }
  return byKey;
}

export async function findUniverseArtist(store: LineupStore, key: string): Promise<UniverseArtist | null> {
  const trimmed = key.trim();
  if (!trimmed) return null;
  return (await findUniverseArtists(store, [trimmed])).get(trimmed) ?? null;
}
