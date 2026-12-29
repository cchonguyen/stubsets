// Inheritance for events linked to a shared edition (docs/ingest-canon-plan.md).
//
// A linked event shows the edition's value for a shared field unless the person overrode that field.
// What they first typed is kept in `captured` (written once, never deleted). The event's own columns
// always hold the person's own latest value, so unlinking can fall back to them.
//
//   resolved field = override, else the edition's value (when it has one), else the event's own value.
//   unlinked field = override, else captured, else the event's own value.
//
// Nothing here calls a model, writes an edition or invents a value. Review rows carry only ids, the field
// name and the old and new public value; never a personal field.
import type { Edition, EditionHeader, ReviewQueueItem, VenueFormatInfo } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import type { CapturedFields, EventOverrides } from '../lineup/types';
import type { LoggedEvent } from './types';
import { applyPatch, EventPatch } from './service';
import { sharedSeriesName } from '../../services/series';
import { tourStopLabel, type NightLike } from '../tours/nightName';

type Shared = 'name' | 'startDate' | 'endDate' | 'venue' | 'city' | 'region' | 'country';
// Event field, key in captured/overrides, and the edition field it follows.
const SHARED: Array<{ field: Shared; key: keyof CapturedFields }> = [
  { field: 'name', key: 'name' },
  { field: 'startDate', key: 'start_date' },
  { field: 'endDate', key: 'end_date' },
  { field: 'venue', key: 'venue' },
  { field: 'city', key: 'city' },
  { field: 'region', key: 'region' },
  { field: 'country', key: 'country' },
];

const clean = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

type PlaceField = 'city' | 'region' | 'country';
const SERIES_PLACE_FIELD: Record<PlaceField, 'seriesCity' | 'seriesRegion' | 'seriesCountry'> = {
  city: 'seriesCity',
  region: 'seriesRegion',
  country: 'seriesCountry',
};

export function editionPlaceValue(
  edition: Pick<EditionHeader, 'city' | 'region' | 'country' | 'seriesKind' | 'seriesCity' | 'seriesRegion' | 'seriesCountry'>,
  field: PlaceField,
): string | undefined {
  return clean(edition[field]) ?? (edition.seriesKind !== 'tour' ? clean(edition[SERIES_PLACE_FIELD[field]]) : undefined);
}

export function resolvedEditionDates(
  edition: Pick<EditionHeader, 'startDate' | 'endDate' | 'weekends'>,
  weekend?: number,
): { startDate?: string; endDate?: string } {
  const weekends = edition.weekends;
  if (weekends && weekends.length > 1) {
    const match = weekend !== undefined ? weekends.find((w) => w.weekend === weekend) : undefined;
    if (!match) return { startDate: undefined, endDate: undefined };
    return { startDate: clean(match.startDate), endDate: clean(match.endDate) };
  }
  if (weekends && weekends.length === 1) {
    return { startDate: clean(weekends[0].startDate), endDate: clean(weekends[0].endDate) };
  }
  return { startDate: clean(edition.startDate), endDate: clean(edition.endDate) };
}

// The shared-fact fields as they stand now.
export function capturedFrom(e: LoggedEvent): CapturedFields {
  return {
    name: e.name,
    year: e.year ?? null,
    month: e.month ?? null,
    start_date: e.startDate ?? null,
    end_date: e.endDate ?? null,
    venue: e.venue ?? null,
    city: e.city ?? null,
    region: e.region ?? null,
    country: e.country ?? null,
  };
}

// Written once: an event that already has captured keeps it.
export function ensureCaptured(e: LoggedEvent): LoggedEvent {
  return e.captured ? e : { ...e, captured: capturedFrom(e) };
}

// Slim batched fetch of shared venue Format/Setting for any editions tied to a canonical venue (0086).
export async function loadVenueFormats(
  store: Pick<LineupStore, 'getVenueFormatMap'>,
  editions: Array<Pick<EditionHeader, 'venueId'> | null | undefined>,
): Promise<Map<string, VenueFormatInfo>> {
  if (!store.getVenueFormatMap) return new Map();
  const venueIds = [...new Set(editions.map((ed) => ed?.venueId).filter((id): id is string => Boolean(id)))];
  if (!venueIds.length) return new Map();
  return store.getVenueFormatMap(venueIds);
}

// Slim batched fetch of tour sibling editions for deriving consecutive non-cancelled Day N stop labels.
export async function loadTourSiblings(
  store: Pick<LineupStore, 'listTourStopSiblings'>,
  editions: Array<Pick<EditionHeader, 'seriesSlug' | 'seriesKind'> | null | undefined>,
): Promise<Map<string, NightLike[]>> {
  if (!store.listTourStopSiblings) return new Map();
  const slugs = [
    ...new Set(
      editions
        .filter((ed): ed is Pick<EditionHeader, 'seriesSlug' | 'seriesKind'> & { seriesSlug: string } =>
          Boolean(ed?.seriesKind === 'tour' && ed.seriesSlug),
        )
        .map((ed) => ed.seriesSlug),
    ),
  ];
  if (!slugs.length) return new Map();
  return store.listTourStopSiblings(slugs);
}

// What a reader sees. Without an edition (or when it is not loaded) the event's own values stand.
export function resolveEvent(
  e: LoggedEvent,
  edition: EditionHeader | Edition | null | undefined,
  venueFormats?: Map<string, VenueFormatInfo>,
  tourSiblings?: Map<string, readonly NightLike[]>,
): LoggedEvent {
  if (!e.editionId || !edition || edition.id !== e.editionId) return e;
  const out: LoggedEvent = { ...e };
  const overrides = e.overrides ?? {};
  const edDates = resolvedEditionDates(edition, out.weekend);
  for (const { field, key } of SHARED) {
    if (key in overrides) (out as any)[field] = overrides[key] ?? undefined;
    else {
      const raw =
        field === 'startDate'
          ? edDates.startDate
          : field === 'endDate'
            ? edDates.endDate
            : field === 'city' || field === 'region' || field === 'country'
              ? editionPlaceValue(edition, field)
              : edition[field];
      const v = clean(raw);
      if (v !== undefined) (out as any)[field] = v;
    }
  }
  if ('series' in overrides) {
    out.series = clean(overrides.series);
  } else if (sharedSeriesName(edition)) {
    out.series = sharedSeriesName(edition);
  }
  if (edition.seriesSlug && edition.seriesKind) {
    out.seriesKind = edition.seriesKind === 'tour' ? 'concert' : 'festival';
  } else {
    delete out.seriesKind;
  }
  if (edition.seriesBrand) out.seriesBrand = edition.seriesBrand;
  else delete out.seriesBrand;
  if (edition.seriesQualifier) out.seriesQualifier = edition.seriesQualifier;
  else delete out.seriesQualifier;
  if (edition.seriesArtistKeys?.length) out.seriesArtistKeys = [...edition.seriesArtistKeys];
  else delete out.seriesArtistKeys;
  if (edition.seriesBrandArtistKeys?.length) out.seriesBrandArtistKeys = [...edition.seriesBrandArtistKeys];
  else delete out.seriesBrandArtistKeys;
  if (edition.artistKeys?.length) out.editionArtistKeys = [...edition.artistKeys];
  else delete out.editionArtistKeys;
  if (edition.logoKey) {
    out.logoKey = edition.logoKey;
    if (edition.logoWidth != null) out.logoWidth = edition.logoWidth;
    else delete out.logoWidth;
    if (edition.logoHeight != null) out.logoHeight = edition.logoHeight;
    else delete out.logoHeight;
    if (edition.logoTreatment) out.logoTreatment = edition.logoTreatment;
    else delete out.logoTreatment;
  } else {
    delete out.logoKey;
    delete out.logoWidth;
    delete out.logoHeight;
    delete out.logoTreatment;
  }
  if (edition.subtitle?.trim()) out.editionSubtitle = edition.subtitle.trim();
  else delete out.editionSubtitle;
  // The edition's weather record is shared, so a linked event shows it. The event's own copy stays as the fallback.
  if (edition.weather) out.weather = edition.weather;
  // The edition's shared Format and house rules (0081), falling back to the venue's default Format/Setting (0086).
  const vf = edition.venueId ? venueFormats?.get(edition.venueId) : undefined;
  if (edition.format) {
    out.editionFormat = edition.format;
    if (edition.formatReason) out.editionFormatReason = edition.formatReason;
    else delete out.editionFormatReason;
  } else if (vf?.defaultFormat) {
    out.editionFormat = vf.defaultFormat;
    out.editionFormatReason = { by: 'venue', reason: 'From venue' };
  } else {
    delete out.editionFormat;
    delete out.editionFormatReason;
  }
  if (vf?.setting) out.venueSetting = vf.setting;
  else delete out.venueSetting;
  if (edition.houseRules?.length) out.editionHouseRules = edition.houseRules;
  else delete out.editionHouseRules;
  if (edition.seriesKind === 'tour') {
    const siblings = edition.seriesSlug ? tourSiblings?.get(edition.seriesSlug) : undefined;
    const stop = tourStopLabel(
      {
        id: edition.id,
        city: out.city,
        venue: out.venue,
        startDate: out.startDate,
        format: out.editionFormat,
        cancelled: edition.cancelled,
      },
      siblings,
    );
    if (stop) out.tourStop = stop;
    else delete out.tourStop;
  } else {
    delete out.tourStop;
  }
  // Keep Set Type in sync between the linked Lineup and Who You Saw: when an edition's lineup is loaded,
  // every seen act on the lineup tracks the lineup performance's set (including clears) so they cannot drift.
  if ('performances' in edition && Array.isArray(edition.performances) && out.seen?.length) {
    const active = edition.performances.filter((p) => p.status !== 'cancelled');
    const bySlot = new Map<string, string | undefined>();
    const byKey = new Map<string, string | undefined>();
    for (const p of active) {
      if (p.slotId && !bySlot.has(`${p.artistKey}::${p.slotId}`)) bySlot.set(`${p.artistKey}::${p.slotId}`, p.set);
      if (!byKey.has(p.artistKey)) byKey.set(p.artistKey, p.set);
    }
    out.seen = out.seen.map((s) => {
      const slotKey = s.slotId ? `${s.key}::${s.slotId}` : '';
      const onLineup = (slotKey && bySlot.has(slotKey)) || byKey.has(s.key);
      if (!onLineup) return s;
      const lineupSet = slotKey && bySlot.has(slotKey) ? bySlot.get(slotKey) : byKey.get(s.key);
      if ((s.set ?? undefined) === (lineupSet ?? undefined)) return s;
      const next = { ...s };
      if (lineupSet) next.set = lineupSet;
      else delete next.set;
      return next;
    });
  }
  if (out.startDate) {
    if (out.startDate !== e.startDate) {
      out.year = Number(out.startDate.slice(0, 4));
      out.month = undefined;
    }
  } else if (edition.year && out.year === undefined) {
    out.year = edition.year;
  }
  // Structural headliner inheritance (docs/specs/event-taxonomy-and-hierarchy.md §3):
  // Precedence: user choice (s.role) > explicit source billing (p.billing) > edition.artistKeys > tour series.artistKeys > brand.artistKeys.
  // - Standalone edition artist_keys (non-festival, non-brand): linked artist(s) inherit headliner; other acts stay neutral.
  // - Tour series with artist_keys: linked artist(s) inherit headliner, other acts inherit support.
  // - Artist-curated brand with artist_keys: curating artist(s) inherit headliner when present; other acts stay neutral.
  if (out.seen?.length) {
    const sourceBilling = new Map<string, string>();
    if ('performances' in edition && Array.isArray(edition.performances)) {
      for (const p of edition.performances) {
        if (p.status !== 'cancelled' && p.billing && !sourceBilling.has(p.artistKey)) {
          sourceBilling.set(p.artistKey, p.billing);
        }
      }
    }
    const isFestivalEdition =
      edition.seriesKind === 'festival' ||
      edition.format === 'festival' ||
      edition.format === 'camping_festival';
    const hasBrandPrecedence = Boolean(edition.seriesBrandId || edition.seriesBrand);
    const editionArtists =
      !isFestivalEdition && !hasBrandPrecedence && edition.artistKeys?.length
        ? new Set(edition.artistKeys)
        : null;
    const tourArtists = edition.seriesKind === 'tour' && edition.seriesArtistKeys?.length ? new Set(edition.seriesArtistKeys) : null;
    const brandArtists = edition.seriesBrandArtistKeys?.length ? new Set(edition.seriesBrandArtistKeys) : null;
    if (editionArtists || tourArtists || brandArtists) {
      out.seen = out.seen.map((s) => {
        if (s.role || sourceBilling.has(s.key)) return s;
        if (editionArtists?.has(s.key)) return { ...s, role: 'headliner' };
        if (editionArtists && !tourArtists && !brandArtists) return s;
        if (tourArtists) return { ...s, role: tourArtists.has(s.key) ? 'headliner' : 'support' };
        if (brandArtists?.has(s.key)) return { ...s, role: 'headliner' };
        return s;
      });
    }
  }
  return out;
}

export const resolveEvents = (
  events: LoggedEvent[],
  editions: Array<EditionHeader | Edition>,
  venueFormats?: Map<string, VenueFormatInfo>,
  tourSiblings?: Map<string, readonly NightLike[]>,
): LoggedEvent[] => {
  const byId = new Map(editions.map((ed) => [ed.id, ed]));
  return events.map((e) => resolveEvent(e, e.editionId ? byId.get(e.editionId) : undefined, venueFormats, tourSiblings));
};

// Clears explicit post-link overrides so the linked event inherits canonical edition/series values again.
// Preserves `captured` (what the person originally typed) and all personal fields.
export function resetEventOverrides(
  event: LoggedEvent,
  edition: EditionHeader | Edition | null | undefined,
  now: Date,
  fields?: ReadonlyArray<keyof EventOverrides>,
): LoggedEvent {
  if (!event.editionId) return event;
  const nextOverrides: EventOverrides = { ...(event.overrides ?? {}) };
  let clearedSeries = false;
  if (!fields || fields.length === 0) {
    clearedSeries = 'series' in nextOverrides || event.seriesSlug !== edition?.seriesSlug;
    for (const k of Object.keys(nextOverrides) as Array<keyof EventOverrides>) delete nextOverrides[k];
  } else {
    for (const k of fields) {
      delete nextOverrides[k];
      if (k === 'series') clearedSeries = true;
    }
  }
  const out: LoggedEvent = {
    ...event,
    overrides: nextOverrides,
    updatedAt: now.toISOString(),
  };
  if (clearedSeries && edition && edition.id === event.editionId) {
    if (edition.seriesSlug) out.seriesSlug = edition.seriesSlug;
    else delete out.seriesSlug;
  }
  return out;
}

export interface OverrideChange {
  field: Shared;
  old: string | null; // the edition's public value
  new: string | null;
}

export interface LinkedPatchResult {
  event: LoggedEvent;
  changes: OverrideChange[]; // new overrides, one review row each
}

// Applies a patch. Unlinked: the person's own values change and captured stays as first written.
// Linked: a shared field that ends up different from what the person saw becomes an override (or drops
// its override when it now equals the edition's value); the event's own columns keep the person's value.
// With `recapture`, an event never edited since it was created takes this patch as what was first
// imported, once.
export function applyLinkedPatch(
  event: LoggedEvent,
  edition: EditionHeader | Edition | null,
  patch: EventPatch,
  now: Date,
  opts: { recapture?: boolean } = {},
): LinkedPatchResult {
  const base = ensureCaptured(event);
  const linked = Boolean(base.editionId && edition && edition.id === base.editionId);
  if (!linked) {
    let next = applyPatch(base, patch, now);
    if (opts.recapture && event.updatedAt === event.createdAt && !event.editionId) next = { ...next, captured: capturedFrom(next) };
    return { event: next, changes: [] };
  }
  const seen = resolveEvent(base, edition);
  const patched = applyPatch(seen, patch, now);
  const overrides: EventOverrides = { ...(base.overrides ?? {}) };
  const changes: OverrideChange[] = [];
  const next: LoggedEvent = { ...patched };
  const multiWeekend = Boolean(edition!.weekends && edition!.weekends.length > 1);
  const weekendChanged = 'weekend' in patch && patched.weekend !== base.weekend && multiWeekend;
  if (weekendChanged) {
    if (!('startDate' in patch)) delete overrides.start_date;
    if (!('endDate' in patch)) delete overrides.end_date;
  }
  const edDates = resolvedEditionDates(edition!, patched.weekend);
  for (const { field, key } of SHARED) {
    const before = clean(seen[field]);
    const after = clean(patched[field]);
    const fromEdition = clean(
      field === 'startDate'
        ? edDates.startDate
        : field === 'endDate'
          ? edDates.endDate
          : field === 'city' || field === 'region' || field === 'country'
            ? editionPlaceValue(edition!, field)
            : edition![field],
    );
    if (field in patch && before !== after) {
      if (after !== undefined && after === fromEdition) delete overrides[key];
      else {
        (overrides as any)[key] = after ?? null;
        changes.push({ field, old: fromEdition ?? null, new: after ?? null });
      }
      (next as any)[field] = after;
    } else {
      if (field in patch && key in overrides && after !== undefined && after === fromEdition) {
        delete overrides[key];
      }
      // Not changed by this patch: keep the person's own stored value, not the edition's.
      (next as any)[field] = base[field];
    }
  }
  // Personal series overrides stay local in overrides.series and never enter review_queue.
  const edSeries = sharedSeriesName(edition);
  if ('series' in patch) {
    const before = clean(seen.series);
    const after = clean(patched.series);
    if (before !== after) {
      if (after !== undefined && after === edSeries) delete overrides.series;
      else overrides.series = after ?? null;
      next.series = after;
    } else {
      if ('series' in overrides && after !== undefined && after === edSeries) delete overrides.series;
      next.series = base.series;
    }
  } else {
    next.series = base.series;
  }
  if (weekendChanged && next.daysAttended.length) {
    const rangeStart = 'start_date' in overrides ? clean(overrides.start_date) : edDates.startDate;
    const rangeEnd = ('end_date' in overrides ? clean(overrides.end_date) : edDates.endDate) ?? rangeStart;
    if (rangeStart) {
      next.daysAttended = next.daysAttended.filter((d) => d >= rangeStart && d <= rangeEnd!);
    } else if (!('daysAttended' in patch)) {
      next.daysAttended = [];
    }
  }
  next.overrides = overrides;
  delete next.seriesKind;
  return { event: next, changes };
}

// Detaches from the edition. Each shared field falls back to the override, else what was first typed
// (captured), else the event's own value. Overrides are cleared; captured stays.
export function unlinkEvent(event: LoggedEvent, now: Date): LoggedEvent {
  const base = ensureCaptured(event);
  const out: LoggedEvent = { ...base, editionId: undefined, overrides: {}, updatedAt: now.toISOString() };
  delete out.seriesKind;
  // Undoing an automatic link: that edition is never linked to on its own again (docs/specs/series-sync.md).
  const auto = base.details?.autoLinked;
  if (auto) {
    const { autoLinked: _gone, ...details } = base.details;
    const declined = [...new Set([...(details.autoLinkDeclined ?? []), auto.editionId])];
    out.details = { ...details, autoLinkDeclined: declined };
  }
  // A later link to another edition contributes again.
  if (out.details?.contributedAt) {
    const { contributedAt: _done, ...details } = out.details;
    out.details = details;
  }
  const overrides = base.overrides ?? {};
  const captured = base.captured ?? {};
  for (const { field, key } of SHARED) {
    const v = key in overrides ? overrides[key] : key in captured ? captured[key] : base[field];
    (out as any)[field] = typeof v === 'string' && v.trim() ? v : undefined;
  }
  if (out.startDate) {
    out.year = Number(out.startDate.slice(0, 4));
    out.month = undefined;
  } else if (!(captured.year == null)) {
    out.year = captured.year ?? undefined;
    out.month = captured.month ?? undefined;
  }
  if ('series' in overrides) out.series = clean(overrides.series);
  return out;
}

// One review row per override: ids, field name and the old and new public value only.
export async function recordOverrides(store: LineupStore, event: LoggedEvent, changes: OverrideChange[]): Promise<ReviewQueueItem[]> {
  const rows: ReviewQueueItem[] = [];
  if (!event.editionId) return rows;
  for (const c of changes) {
    rows.push(
      await store.addReviewItem({
        kind: 'override',
        editionId: event.editionId,
        eventId: event.id,
        payload: { field: c.field, old: c.old, new: c.new },
      }),
    );
  }
  return rows;
}

// Every reader of the event log that shows or matches on venue, date or city goes through this, so a
// linked event is seen with its edition's values (the same view GET /api/events gives).
export async function listResolvedEvents(store: Pick<LineupStore, 'listEvents' | 'getEditions'>): Promise<LoggedEvent[]> {
  const raw = await store.listEvents();
  const ids = [...new Set(raw.map((e) => e.editionId).filter((id): id is string => Boolean(id)))];
  return resolveEvents(raw, ids.length ? await store.getEditions(ids) : []);
}
