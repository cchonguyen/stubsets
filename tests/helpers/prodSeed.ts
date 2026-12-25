// Production-sized shared catalog for budget tests (row counts read from the live database, 2026-12-14):
// 3,257 artists, 580 artist aliases, 180 series, 416 editions, 6,114 performances, 143 brands, 407 records,
// 210 venues, 240 venue aliases. Names are synthetic; only the sizes matter.
import { fakeSupabase, type FakeSupabase } from './fakeSupabase.ts';

export const PROD = { artists: 3257, aliases: 580, series: 180, editions: 416, performances: 6114, brands: 143, entities: 407, venues: 210, venueAliases: 240 };

export function prodSupabase(opts: Parameters<typeof fakeSupabase>[0] = {}): FakeSupabase {
  const f = fakeSupabase(opts);
  const pad = (i: number) => String(i).padStart(4, '0');
  f.seed('canonical_artists', Array.from({ length: PROD.artists }, (_, i) => ({ key: `artist ${pad(i)}`, name: `Artist ${pad(i)}`, mbid: i % 3 ? null : `mb-${i}` })));
  f.seed('artist_aliases', Array.from({ length: PROD.aliases }, (_, i) => ({ alias_normalized: `alias ${pad(i)}`, canonical_name: `Artist ${pad(i)}` })));
  f.seed('event_series', Array.from({ length: PROD.series }, (_, i) => ({ slug: `fest-${pad(i)}`, name: `Festival ${pad(i)}`, kind: i % 4 ? 'festival' : 'tour', aliases: [] })));
  f.seed('event_editions', Array.from({ length: PROD.editions }, (_, i) => ({
    id: `ed-${pad(i)}`, key: `fest-${pad(i % PROD.series)}/${2020 + (i % 7)}`, series_slug: `fest-${pad(i % PROD.series)}`, year: 2020 + (i % 7),
    name: `Festival ${pad(i % PROD.series)} ${2020 + (i % 7)}`, status: i % 5 ? 'verified' : 'provisional', start_date: `${2020 + (i % 7)}-0${1 + (i % 9)}-1${i % 10}`,
    venue: `Venue ${pad(i % PROD.venues)}`, city: 'Los Angeles', region: 'CA', country: 'US', updated_at: '2026-12-01T00:00:00Z',
  })));
  f.seed('performances', Array.from({ length: PROD.performances }, (_, i) => ({ edition_id: `ed-${pad(i % PROD.editions)}`, artist_key: `artist ${pad(i % PROD.artists)}`, name: `Artist ${pad(i % PROD.artists)}`, status: 'billed', days: [], stages: [], sources: [] })));
  f.seed('organizations', Array.from({ length: PROD.entities }, (_, i) => (i % 3 === 0 ? { id: `ent-${pad(i)}`, name: `Record ${pad(i)}`, name_normalized: `record ${pad(i)}`, aliases: [], attrs: {} } : null)).filter(Boolean) as any[]);
  f.seed('user_entities', Array.from({ length: PROD.entities }, (_, i) => (i % 3 !== 0 ? { user_id: 'owner-1', id: `ent-${pad(i)}`, kind: 'venue', name: `Record ${pad(i)}`, name_normalized: `record ${pad(i)}`, attrs: {} } : null)).filter(Boolean) as any[]);
  f.seed('brands', Array.from({ length: PROD.brands }, (_, i) => ({ id: `brand-${pad(i)}`, name: `Brand ${pad(i)}`, name_key: `brand ${pad(i)}`, organization_id: null, organization_ids: [] })));
  f.seed('canonical_venues', Array.from({ length: PROD.venues }, (_, i) => ({ id: `ven-${pad(i)}`, name: `Venue ${pad(i)}`, city: 'Los Angeles', region: 'CA', country: 'US' })));
  f.seed('venue_aliases', Array.from({ length: PROD.venueAliases }, (_, i) => ({ alias_normalized: `venue ${pad(i)}`, venue_id: `ven-${pad(i % PROD.venues)}` })));
  return f;
}
