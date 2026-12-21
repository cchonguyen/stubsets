// One-time seed of canonical_venues.default_format and setting from the owner's Manage venue labels
// (docs/specs/format-and-badges.md). Preview first; Apply writes only empty fields on
// canonical_venues and optionally unlinks redundant standalone Indoor/Outdoor Manage labels.

import type { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/text';
import type { Setting } from '../../shared/formats';

export interface VenueFormatSeedRow {
  venueId: string;
  venueName: string;
  defaultFormat?: string;
  setting?: Setting;
  labels: string[];
}

export interface VenueFormatSeedPlan {
  rows: VenueFormatSeedRow[];
  standaloneSettingLinks: number;
}

export interface VenueFormatSeedResult {
  updated: number;
  skipped: number;
  cleanedLinks: number;
}

const LABEL_MAP: Record<string, { defaultFormat?: string; setting?: Setting }> = {
  nightclub: { defaultFormat: 'club_night', setting: 'indoor' },
  'warehouse party': { defaultFormat: 'warehouse', setting: 'indoor' },
  'underground rave': { defaultFormat: 'underground_rave', setting: 'indoor' },
  'arena/stadium': { defaultFormat: 'arena', setting: 'indoor' },
  amphitheatre: { defaultFormat: 'amphitheatre', setting: 'outdoor' },
  amphitheater: { defaultFormat: 'amphitheatre', setting: 'outdoor' },
  'concert hall': { defaultFormat: 'concert', setting: 'indoor' },
  'exposition hall': { defaultFormat: 'convention', setting: 'indoor' },
  cruise: { defaultFormat: 'boat', setting: 'water' },
  rooftop: { defaultFormat: 'rooftop', setting: 'rooftop' },
  'pool party': { defaultFormat: 'pool_party', setting: 'outdoor' },
  'block party': { defaultFormat: 'block_party', setting: 'outdoor' },
  'circuit party': { defaultFormat: 'circuit_party' },
  afterparty: { defaultFormat: 'afterparty' },
  field: { setting: 'outdoor' },
  grounds: { setting: 'outdoor' },
  park: { setting: 'outdoor' },
  waterfront: { setting: 'outdoor' },
  outdoor: { setting: 'outdoor' },
  indoor: { setting: 'indoor' },
};

const STANDALONE_SETTING_LABELS = new Set(['indoor', 'outdoor']);

function inferFromLabels(labels: Array<{ name: string; group?: string }>): { defaultFormat?: string; setting?: Setting } {
  const formats = new Set<string>();
  const settings = new Set<Setting>();
  for (const l of labels) {
    const key = l.name.trim().toLowerCase();
    const hit = LABEL_MAP[key];
    if (hit?.defaultFormat) formats.add(hit.defaultFormat);
    if (hit?.setting) settings.add(hit.setting);
    const g = l.group?.trim().toLowerCase();
    if (!hit?.setting && (g === 'indoor' || g === 'outdoor')) settings.add(g);
  }
  return {
    ...(formats.size === 1 ? { defaultFormat: [...formats][0] } : {}),
    ...(settings.size === 1 ? { setting: [...settings][0] } : {}),
  };
}

export async function planVenueFormatSeed(store: LineupStore): Promise<VenueFormatSeedPlan> {
  const [venues, entities, links] = await Promise.all([
    store.listCanonicalVenues(),
    store.listEntities(),
    store.listEntityLinks(),
  ]);
  const byId = new Map(entities.filter((e) => !e.mergedIntoId).map((e) => [e.id, e]));
  const labelsByVenueName = new Map<string, Array<{ name: string; group?: string }>>();
  let standaloneSettingLinks = 0;

  for (const l of links) {
    if (l.role !== 'has_label') continue;
    const venue = byId.get(l.fromId);
    const label = byId.get(l.toId);
    if (venue?.kind !== 'venue' || label?.kind !== 'label' || !venue.name) continue;
    if (STANDALONE_SETTING_LABELS.has(label.name.trim().toLowerCase())) standaloneSettingLinks++;
    const key = normalizeName(venue.name);
    const group = typeof label.attrs?.group === 'string' ? label.attrs.group : undefined;
    labelsByVenueName.set(key, [...(labelsByVenueName.get(key) ?? []), { name: label.name, group }]);
  }

  const rows: VenueFormatSeedRow[] = [];
  for (const v of venues) {
    const labels = labelsByVenueName.get(normalizeName(v.name));
    if (!labels?.length) continue;
    const inferred = inferFromLabels(labels);
    const defaultFormat = !v.defaultFormat ? inferred.defaultFormat : undefined;
    const setting = !v.setting ? inferred.setting : undefined;
    if (!defaultFormat && !setting) continue;
    rows.push({
      venueId: v.id,
      venueName: v.name,
      ...(defaultFormat ? { defaultFormat } : {}),
      ...(setting ? { setting } : {}),
      labels: [...new Set(labels.map((l) => l.name))],
    });
  }
  rows.sort((a, b) => a.venueName.localeCompare(b.venueName));
  return { rows, standaloneSettingLinks };
}

export async function applyVenueFormatSeed(
  store: LineupStore,
  input: { venueIds?: string[]; cleanupStandaloneSettingLabels?: boolean } = {},
): Promise<VenueFormatSeedResult> {
  if (!store.updateVenueFormat) return { updated: 0, skipped: 0, cleanedLinks: 0 };
  const plan = await planVenueFormatSeed(store);
  const want = input.venueIds?.length ? new Set(input.venueIds) : null;
  const targets = want ? plan.rows.filter((r) => want.has(r.venueId)) : plan.rows;

  let updated = 0;
  let skipped = 0;
  const seededVenueNames = new Set<string>();

  for (const r of targets) {
    const patch: { defaultFormat?: string; setting?: Setting } = {};
    if (r.defaultFormat) patch.defaultFormat = r.defaultFormat;
    if (r.setting) patch.setting = r.setting;
    const res = await store.updateVenueFormat(r.venueId, patch);
    if (res) {
      updated++;
      if (res.setting) seededVenueNames.add(normalizeName(res.name));
    } else {
      skipped++;
    }
  }

  let cleanedLinks = 0;
  if (input.cleanupStandaloneSettingLabels) {
    const [venues, entities, links] = await Promise.all([
      store.listCanonicalVenues(),
      store.listEntities(),
      store.listEntityLinks(),
    ]);
    for (const v of venues) if (v.setting) seededVenueNames.add(normalizeName(v.name));
    const byId = new Map(entities.filter((e) => !e.mergedIntoId).map((e) => [e.id, e]));
    const standaloneLabelIds = new Set(
      entities
        .filter((e) => !e.mergedIntoId && e.kind === 'label' && STANDALONE_SETTING_LABELS.has(e.name.trim().toLowerCase()))
        .map((e) => e.id),
    );
    const affectedEntityIds = new Set<string>();
    for (const l of links) {
      if (l.role !== 'has_label' || !standaloneLabelIds.has(l.toId)) continue;
      const venue = byId.get(l.fromId);
      if (venue?.kind === 'venue' && seededVenueNames.has(normalizeName(venue.name))) {
        affectedEntityIds.add(venue.id);
        cleanedLinks++;
      }
    }
    if (affectedEntityIds.size) {
      const kept = links.filter(
        (l) =>
          (affectedEntityIds.has(l.fromId) || affectedEntityIds.has(l.toId)) &&
          !(l.role === 'has_label' && affectedEntityIds.has(l.fromId) && standaloneLabelIds.has(l.toId)),
      );
      await store.replaceEntityLinks([...affectedEntityIds], kept);
    }
  }

  return { updated, skipped, cleanedLinks };
}
