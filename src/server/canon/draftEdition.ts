// Draft edition for an unlinked dated event (docs/specs/who-i-saw-lineup.md).
//
// The event's typed name, full start date and typed venue, city and state become a `provisional` shared edition,
// the same shape a member entry already creates (persistOwnEntry, src/server/events/details.ts). The event is then
// linked to it, so its Who I Saw acts can join the shared lineup as candidates. No personal field, user id or event
// id goes into the edition. Unlink declines the edition (`details.autoLinkDeclined`), so it is not linked again.
import type { Edition } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import type { LoggedEvent } from '../events/types';
import { seriesSlugFor } from '../lineup/text';
import { upsertOccurrence } from './match';
import { linkedToEdition } from './autoLink';

export const DRAFT_LINK_REASON = 'Draft edition from your entry';

// The place and end date a member entry passes on to a shared edition: what the person typed, what their own
// ticket email says, or what they explicitly accepted from a Stage 1 candidate (discovered). A city or state filled
// from the venue goes along only with that venue. Without this, an entry imported from a ticket email or accepted
// from a discovered candidate carried no venue and could not create or match the shared edition properly.
const OWN_SOURCES = new Set(['user', 'email', 'discovered']);
export function memberEntryPlace(event: Pick<LoggedEvent, 'venue' | 'city' | 'region' | 'endDate' | 'sources'>): {
  venue?: string;
  city?: string;
  region?: string;
  endDate?: string;
} {
  const own = (f: 'venue' | 'city' | 'region' | 'endDate') => OWN_SOURCES.has(event.sources?.[f]?.sourceType ?? '');
  const venue = own('venue') ? event.venue?.trim() || undefined : undefined;
  const place = (f: 'city' | 'region') =>
    own(f) || (venue && event.sources?.[f]?.sourceType === 'venue') ? event[f]?.trim() || undefined : undefined;
  const city = place('city');
  const region = place('region');
  const endDate = own('endDate') ? event.endDate || undefined : undefined;
  return { ...(venue ? { venue } : {}), ...(city ? { city } : {}), ...(region ? { region } : {}), ...(endDate ? { endDate } : {}) };
}
const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function ensureDraftEdition(
  store: LineupStore,
  event: LoggedEvent,
  now: Date,
): Promise<{ event: LoggedEvent; edition: Edition } | null> {
  if (event.editionId || event.deletedAt || event.attendance === 'missed') return null;
  if (!event.name?.trim() || typeof event.startDate !== 'string' || !FULL_DATE.test(event.startDate)) return null;

  const r = await upsertOccurrence(store, {
    name: event.name,
    startDate: event.startDate,
    ...memberEntryPlace(event),
    subjectKey: seriesSlugFor(event.name),
    externalIds: [],
    trust: 'provisional',
    actor: 'member:entry',
    reason: 'Member entry',
  });
  if (!(r.action === 'created' || r.action === 'updated' || r.action === 'unchanged') || !r.edition) return null;

  const found = r.edition;
  // The person unlinked this edition before: do not link it again on their behalf.
  if (event.details?.autoLinkDeclined?.includes(found.id)) return null;

  const linked = linkedToEdition(event, found, now);
  const reason = DRAFT_LINK_REASON;
  const draft: LoggedEvent = {
    ...linked,
    details: { ...linked.details, autoLinked: { editionId: found.id, at: now.toISOString(), reason } },
  };
  const edition = Array.isArray(found.performances) ? found : ((await store.getEdition(found.id)) ?? found);
  return { event: draft, edition };
}
