import type { CapturedFields, EditionWeekend, EventOverrides, JobStatus, LoggedEventInheritance, SourceType } from '../lineup/types';
import type { Billing } from '../lineup/billing';
import type { Attendance } from './attendance';

declare module '../lineup/types' {
  interface CapturedFields {
    series?: string | null;
    region?: string | null;
  }
}

export type { CapturedFields, EventOverrides };

// Your personal log: one LoggedEvent per thing you attended. Stage 1 fills its
// name, date and place; stage 2 (the lineup lookup) links it to a canonical
// edition. See REQUIREMENTS.md and ARCHITECTURE.md.

export type EventField = 'startDate' | 'endDate' | 'venue' | 'city' | 'region' | 'country';
export const EVENT_FIELDS: EventField[] = ['startDate', 'endDate', 'venue', 'city', 'region', 'country'];

export interface EventFacts {
  name: string;
  year?: number;
  month?: number; // 1-12, when you gave a month without a day
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  venue?: string;
  city?: string; // the city alone ("Las Vegas")
  region?: string; // the state or province: "NV" in the US and Canada, in full elsewhere
  country?: string;
}

// Where a field's value came from: you, a cited source, or (city, state and
// country) the place of the event's venue (src/server/entities/venuePlace.ts).
// 'edition': copied from a confirmed canonical edition (editionId), when you
// tapped its suggestion. Shown as "from the canonical edition".
export interface FieldSource {
  sourceType: SourceType | 'venue' | 'edition';
  sourceUrl?: string;
  quote?: string; // the words it was read from (an email, say)
  editionId?: string;
}

export type EventTypeHint = 'afterparty' | 'pre_party' | 'festival' | 'multi_stage' | 'residency' | 'club_night';

export interface StagedPerformer {
  rawName: string;
  artistKey: string | null; // null = unmatched; never auto-inserted into canonical_artists
  role: 'headliner' | 'support' | 'unknown';
}

export type AcceptedBundleField = 'date' | 'endDate' | 'venue' | 'region' | 'format' | 'series' | 'performers';

export interface BundleApplyPayload {
  endDate?: string;
  region?: string;
  format?: string;
  replaceFormat?: boolean;
  seriesSlug?: string;
  seriesName?: string;
  editionId?: string;
  performers?: Array<{ rawName: string; artistKey: string | null }>;
}

// A suggestion from a structured source during stage 1 research, or a canonical
// series edition waiting for disambiguation.
export interface DetailCandidate {
  id: string;
  editionId?: string;
  seriesSlug?: string;
  seriesName?: string;
  weekends?: EditionWeekend[];
  name?: string;
  tourName?: string;
  startDate?: string;
  endDate?: string;
  venue?: string;
  city?: string; // "City, ST" as sources give it; split when it is stored
  region?: string;
  country?: string;
  // Deterministic inferred Format (src/server/events/formatGuess.ts) using canonical src/shared/formats.ts keys.
  inferredFormat?: { format: string; by: 'name' | 'scale' | 'venue-label' | 'venue'; reason: string };
  // quote: the words a web page used for the date, when it came from web search.
  // readBy: 'gemini' when Gemini read the page (verbatim-checked in code),
  // or 'schema_ld' when verified schema.org JSON-LD was extracted in code.
  sources: Array<{ sourceType: SourceType; sourceUrl: string; fields: EventField[]; quote?: string; readBy?: 'gemini' | 'schema_ld' }>;
  // Performers the listing names (Ticketmaster attractions, the setlist.fm
  // artist). Used only to confirm an act named in the event's own name.
  performers?: Array<{ name: string; sourceType: SourceType; sourceUrl: string }>;
  // Noise-filtered performers matched in 1 batched lookup against canonical_artists (zero auto-creation).
  stagedPerformers?: StagedPerformer[];
  // Structural event type signals from Tier 1/2 payloads for Rule 3 format inference.
  eventTypeHints?: EventTypeHint[];
  stageCount?: number;
  billSize?: number;
  // When true, this candidate is never auto-applied (even when the event already has a full startDate);
  // it always waits in status: 'choose' for an explicit tap.
  chooseOnly?: boolean;
  // Provenance badge hint for non-fetched candidates ('catalog_tier0': local catalog edition, 'snippet': Brave search preview, 'pasted': user pasted text).
  origin?: 'catalog_tier0' | 'snippet' | 'pasted';
}

// pending: not researched yet; needs_date: research needs at least a year;
// matched: a source confirmed the date you gave and filled empty fields;
// choose: candidates wait for your pick; candidates: canonical series editions wait for pick/dismiss;
// none: nothing found; resolved: you picked or dismissed; off: no stage 1 source is configured.
export type DetailsStatus = 'pending' | 'needs_date' | 'matched' | 'choose' | 'candidates' | 'none' | 'resolved' | 'off';

export interface EventDetails {
  status: DetailsStatus;
  candidates: DetailCandidate[];
  notes: string[];
  checkedAt?: string;
  skipCanon?: boolean;
  // Set when the app linked this event to a shared edition on its own (docs/specs/series-sync.md).
  autoLinked?: { editionId: string; at: string; reason: string };
  // Editions this event was unlinked from after an automatic link: never linked to on its own again.
  autoLinkDeclined?: string[];
  // Set once this linked event's ticked acts (and, for the owner, its venue and place) went to the shared edition.
  contributedAt?: string;
  // Set when the auto-link pass tried a draft edition and could not link one (several matches, or declined before).
  // The pass skips it from then on; saving Who I Saw acts on the event still tries again, and a verified match still links.
  draftTriedAt?: string;
  // Close matches kept when research filled the event on its own (Stage 5.3, "Did you mean?"); a tap takes one, "Keep mine" removes them.
  nearMatches?: DetailCandidate[];
  // Set once deep search (Stage 4b, src/server/events/deepSearch.ts) ran on its own for this event; it never runs on its own again.
  deepSearchedAt?: string;
}

// How an act played, as you mark it or as billed on a lineup (e.g. "DJ Set", "Live", "Sunrise Set").
export type SetKind = string;

// Artist: headliner, or no role stated. Supporting: role 'support', which
// needs a source that says so, or you.
// set and b2b are yours only. Acts in a B2B are still separate seen acts, so
// each one is credited; b2b lists the keys of the others on this event.
export interface SeenAct {
  id?: string; // unique instance id for this performance on the event
  key: string; // normalized name
  name: string;
  alias?: string; // collaborative project moniker (e.g. Subjohnics, Kx5)
  from: 'you' | 'lineup';
  role?: Billing;
  roleFrom?: 'you' | 'lineup';
  favourite?: boolean; // your favourite set(s) of the event
  set?: SetKind; // in a B2B: how the B2B was played
  b2b?: string[];
  slotId?: string; // links acts in the same B2B slot or performance
  // In a B2B, you also saw this act play on its own at the event; soloSet is
  // how that set was played. Still supported for backward compatibility.
  solo?: boolean;
  soloSet?: SetKind;
  // The artist record this act points at (src/server/entities/). Filled from
  // the name on every save while names stay the source of truth.
  artistId?: string;
  // Surprise guests: artists who came out unannounced during this act's set
  // (docs/specs/surprise-guests.md). A modifier on the act, never a seen act
  // of their own, so they never count as seeing the artist.
  guests?: SeenGuest[];
}

export interface SeenGuest {
  key: string; // normalized name, the same key as any act
  name: string;
  from: 'you' | 'lineup'; // you added it, or it came from the shared edition
  // The artist record this guest points at, the same records acts use, so a
  // guest links to the artist's page. Filled from the name on every save.
  artistId?: string;
}

// The weather where and when the event was, from the Open-Meteo archive
// (weather.ts). Fetched only when you ask, and only for a city it can place
// exactly as you wrote it.
export interface WeatherDay {
  date: string; // YYYY-MM-DD
  high?: number; // °C
  low?: number; // °C
  precipitation?: number; // mm
  code?: number; // WMO weather code
}

export interface EventWeather {
  place: string; // the place Open-Meteo matched to your city
  latitude: number;
  longitude: number;
  days: WeatherDay[];
  sourceUrl: string;
  checkedAt: string;
  // The event's city changed after this was looked up (its venue's place
  // filled another one). Kept as it is; look it up again to replace it.
  cityChanged?: boolean;
}

// Concert or festival. Worked out from the event (scale.ts) unless you set it.
export type EventKind = 'concert' | 'festival';

export interface LoggedEvent extends EventFacts, LoggedEventInheritance {
  id: string;
  input: string; // the line you typed
  // Where each fact came from; `ticketPrice` only when a ticket email gave it.
  sources: Partial<Record<EventField | 'ticketPrice', FieldSource>>;
  details: EventDetails;
  lineupJobId?: string;
  editionId?: string;
  deletedAt?: string; // set when you delete the show; cleared by Restore. Reads skip deleted shows.
  seen: SeenAct[];
  kind?: EventKind; // your choice; absent means worked out by the rule
  // Read-only from the linked canonical edition's series (festival -> 'festival', tour -> 'concert'); never persisted.
  seriesKind?: EventKind;
  // Read-only taxonomy context from the linked edition's series/brand (0087); never persisted.
  seriesBrand?: string;
  seriesQualifier?: string;
  seriesArtistKeys?: string[];
  seriesBrandArtistKeys?: string[];
  // Read-only canonical headlining artist keys from the linked edition (0102); never persisted.
  editionArtistKeys?: string[];
  // Read-only resolved festival logo (series override ?? brand logo, 0103); never persisted.
  logoKey?: string;
  logoWidth?: number;
  logoHeight?: number;
  logoTreatment?: import('../lineup/types').LogoTreatment;
  // Read-only subtitle & derived tour stop ("Los Angeles Day 2", "Los Angeles Afterparty"), filled in by resolveEvent; never persisted.
  editionSubtitle?: string;
  tourStop?: string;
  // Read-only summary booleans from logged_events_slim (0091) on list reads where sources/details are trimmed; never persisted.
  fromEmail?: boolean;
  dateConfirmed?: boolean;
  // The linked edition's shared Format (0081) or inherited venue default Format/Setting (0086), filled in by resolveEvent; never stored on the event.
  editionFormat?: string;
  editionFormatReason?: import('../lineup/types').FormatReason;
  editionHouseRules?: string[];
  venueSetting?: import('../../shared/formats').Setting;
  // What kind of night it was (club night, warehouse party, block party, ...),
  // in your words. Separate from kind, and never filled on its own.
  format?: string;
  // The festival or tour this event is one edition of ("EDC Las Vegas"), in
  // your words. Editions with the same series show as "<series> <year>".
  // Set only by you; the Table can offer a name from your own event names.
  series?: string;
  // The shared series (event_series.slug) this event points at (0058). Worked out in code when the series
  // changes (eventSeriesSlug in routes.ts); `series` above stays as your own wording.
  seriesSlug?: string;
  // Which weekend of a festival that runs more than one (Weekend 1, 2, ...),
  // as you pick it. Shown with the series.
  weekend?: number;
  // 'planned': added before it happened, not yet confirmed; 'missed': you
  // said you didn't go. Absent: you went. See attendance.ts.
  attendance?: Attendance;
  weather?: EventWeather;
  daysAttended: string[];
  companions: string[];
  // Multi-user with the vault on: the people who went, by record id. Their
  // names are encrypted, so `companions` stays empty and the browser fills the
  // names in (src/services/vaultPeople.ts).
  personIds?: string[];
  // Added in the browser, never stored: the vault is locked, so the people who
  // went could not be read (the page says "Vault locked", not "no one").
  peopleLocked?: boolean;
  rating?: number;
  ticketPrice?: number;
  // ISO 4217 code of ticketPrice ("CAD"); absent means US dollars
  // (docs/specs/ticket-currency.md).
  ticketCurrency?: string;
  notes?: string;
  // The records this event's names point at, filled from those names on
  // every save (src/server/entities/link.ts). Absent when the entity tables
  // (migration 0014) are not there yet.
  refs?: EventRefs;
  createdAt: string;
  updatedAt: string;
}

export interface EventRefs {
  venueId: string | null;
  placeId: string | null;
  seriesId: string | null;
  companionIds: Array<string | null>; // in the order of `companions`; null for a name with no letters or digits
}

// What the event list shows about a running or finished lineup lookup.
export interface LineupSummary {
  jobId: string;
  status: JobStatus;
  actCount: number;
  waitingReason?: string;
  nextAttemptAt?: string;
}
