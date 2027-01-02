import { randomUUID } from 'node:crypto';
import type { EditionHeader, LookupJob, VenueFormatInfo } from '../../types';
import type { ActivityPageQuery, ActivityPageResult, MemberEventsBundle, TourStopSibling } from '../types';
import { LoggedEvent, type SeenAct } from '../../../events/types';
import { diffEvent, type ActivityDraft, type ActivityEntry } from '../../../events/activityLog';
import { isCiphertext } from '../../../auth/vault';
import { normalizeCountryDisplay, splitEventCity } from '../../../events/regions';
import type { LineupFacts } from '../../../events/scale';
import type { EmailImport } from '../../../events/email/types';
import { dbError } from '../../budget';
import { SHARE_EVENT_COLUMNS, type ShareLink } from '../../../share/types';
import { isMissingRelation, SupabaseRepoBase, toEditionHeader } from './shared';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanSetText(v: string | null | undefined): string {
  return (v ?? '').replace(/\u00a0/g, ' ').trim();
}

export interface LoggedEventSetRow {
  id: string;
  logged_event_id: string;
  artist_id: string | null;
  artist_key: string;
  custom_artist_name: string;
  billed_alias: string | null;
  set_qualifier: string | null;
  role: 'headliner' | 'support' | null;
  role_source: 'you' | 'lineup' | null;
  favourite: boolean;
  solo: boolean;
  solo_set: string | null;
  source: 'you' | 'lineup';
  slot_id: string | null;
  b2b: string[];
  guests: unknown[];
  position: number;
}

// Convert a LoggedEvent's seen[] into normalized logged_event_sets rows,
// deduplicating deterministically against the two partial unique indexes
// (slot_id IS NULL vs slot_id IS NOT NULL) so dual-write inserts never hit 23505.
export function seenToSetRows(eventId: string, seen: SeenAct[]): LoggedEventSetRow[] {
  if (!Array.isArray(seen) || !seen.length) return [];
  const parsed: Array<LoggedEventSetRow & { pos: number; b2bSorted: string }> = [];
  for (let i = 0; i < seen.length; i++) {
    const a = seen[i];
    if (!a || typeof a !== 'object') continue;
    const key = cleanSetText(a.key);
    const name = cleanSetText(a.name);
    if (!key || !name) continue;
    const slotId = cleanSetText(a.slotId) || null;
    const b2b = Array.isArray(a.b2b) ? a.b2b.map((x) => cleanSetText(x)).filter(Boolean) : [];
    const role = a.role === 'headliner' || a.role === 'support' ? a.role : null;
    const roleSource = a.roleFrom === 'you' || a.roleFrom === 'lineup' ? a.roleFrom : null;
    const source = a.from === 'lineup' ? 'lineup' : 'you';
    parsed.push({
      id: typeof a.id === 'string' && UUID_RE.test(a.id) ? a.id : randomUUID(),
      logged_event_id: eventId,
      artist_id: typeof a.artistId === 'string' && UUID_RE.test(a.artistId) ? a.artistId : null,
      artist_key: key,
      custom_artist_name: name,
      billed_alias: cleanSetText(a.alias) || null,
      set_qualifier: cleanSetText(a.set) || null,
      role,
      role_source: roleSource,
      favourite: Boolean(a.favourite),
      solo: Boolean(a.solo),
      solo_set: cleanSetText(a.soloSet) || null,
      source,
      slot_id: slotId,
      b2b,
      guests: Array.isArray(a.guests) ? a.guests : [],
      position: i,
      pos: i,
      b2bSorted: [...b2b].sort().join('\u0000'),
    });
  }

  // Drop orphan slot_id IS NULL B2B duplicates when the same artist already has a slotted B2B with identical partners.
  const slottedB2bKeys = new Set(
    parsed.filter((r) => r.slot_id && r.b2b.length > 0).map((r) => `${r.artist_key}\u0000${r.b2bSorted}`),
  );
  const filtered = parsed.filter(
    (r) => !(!r.slot_id && r.b2b.length > 0 && slottedB2bKeys.has(`${r.artist_key}\u0000${r.b2bSorted}`)),
  );

  // Deduplicate on the two partial unique keys while merging boolean flags and keeping best spelling/source.
  const groups = new Map<string, LoggedEventSetRow & { pos: number }>();
  const rank = (r: LoggedEventSetRow & { pos: number }) => ({
    mixedCase: r.custom_artist_name !== r.custom_artist_name.toUpperCase() ? 1 : 0,
    fromYou: r.source === 'you' ? 1 : 0,
  });
  for (const { b2bSorted: _b2bSorted, ...r } of filtered) {
    const uniqKey = r.slot_id
      ? `S:${r.slot_id}\u0000${r.artist_key}`
      : `0:${r.artist_key}\u0000${(r.set_qualifier ?? '').toLowerCase()}`;
    const existing = groups.get(uniqKey);
    if (!existing) {
      groups.set(uniqKey, { ...r });
      continue;
    }
    const rRank = rank(r);
    const eRank = rank(existing);
    const rWins =
      rRank.mixedCase > eRank.mixedCase ||
      (rRank.mixedCase === eRank.mixedCase && rRank.fromYou > eRank.fromYou) ||
      (rRank.mixedCase === eRank.mixedCase && rRank.fromYou === eRank.fromYou && r.pos < existing.pos);
    const winner = rWins ? r : existing;
    const loser = rWins ? existing : r;
    groups.set(uniqKey, {
      ...winner,
      artist_id: winner.artist_id ?? loser.artist_id,
      billed_alias: winner.billed_alias ?? loser.billed_alias,
      set_qualifier: winner.set_qualifier ?? loser.set_qualifier,
      role: winner.role ?? loser.role,
      role_source: winner.role_source ?? loser.role_source,
      favourite: winner.favourite || loser.favourite,
      solo: winner.solo || loser.solo,
      solo_set: winner.solo_set ?? loser.solo_set,
      b2b: winner.b2b.length ? winner.b2b : loser.b2b,
      guests: winner.guests.length ? winner.guests : loser.guests,
      pos: Math.min(winner.pos, loser.pos),
    });
  }

  const usedIds = new Set<string>();
  return [...groups.values()]
    .sort((a, b) => a.pos - b.pos || a.artist_key.localeCompare(b.artist_key) || a.id.localeCompare(b.id))
    .map(({ pos: _pos, ...row }, idx) => {
      let id = row.id;
      while (usedIds.has(id)) id = randomUUID();
      usedIds.add(id);
      return { ...row, id, position: idx };
    });
}

const rowToShareLink = (r: any): ShareLink => ({
  id: r.id,
  codeHash: r.code_hash,
  settings: r.settings,
  createdAt: r.created_at,
  revokedAt: r.revoked_at ?? undefined,
  userId: r.user_id ?? undefined,
});

export class SupabaseEventsRepo extends SupabaseRepoBase {
  // Personal --------------------------------------------------------------

  eventToRow(event: LoggedEvent) {
    const e = splitEventCity(event);
    return {
      id: e.id,
      input: e.input,
      name: e.name,
      year: e.year ?? null,
      month: e.month ?? null,
      start_date: e.startDate ?? null,
      end_date: e.endDate ?? null,
      venue: e.venue ?? null,
      city: e.city ?? null,
      region: e.region ?? null,
      country: normalizeCountryDisplay(e.country) ?? null,
      sources: e.sources,
      details: e.details,
      lineup_job_id: e.lineupJobId ?? null,
      edition_id: e.editionId ?? null,
      kind: e.kind ?? null,
      format: e.format ?? null,
      series: e.series ?? null,
      series_slug: e.seriesSlug ?? null,
      weekend: e.weekend ?? null,
      attendance: e.attendance ?? null,
      weather: e.weather ?? null,
      days_attended: e.daysAttended,
      companions: e.companions,
      rating: e.rating ?? null,
      ticket_price: e.ticketPrice ?? null,
      // 0077: written only when the event carries the key (a price not in US
      // dollars, or one just set back to US dollars), so other saves work
      // before the migration.
      ...('ticketCurrency' in e ? { ticket_currency: e.ticketCurrency ?? null } : {}),
      notes: e.notes ?? null,
      // Only once linked (0014): an event saved without the entity tables
      // leaves these columns out, so it saves before the migration too.
      ...(e.personIds ? { person_ids: e.personIds } : {}),
      // 0041: written only when set, so a save works before the migration. The database keeps captured once set.
      ...(e.captured ? { captured: e.captured } : {}),
      ...(e.overrides ? { overrides: e.overrides } : {}),
      ...(e.refs
        ? {
            venue_id: e.refs.venueId,
            place_id: e.refs.placeId,
            series_id: e.refs.seriesId,
            companion_ids: e.refs.companionIds,
          }
        : {}),
      created_at: e.createdAt,
      updated_at: e.updatedAt,
    };
  }

  // Rows saved before the state had its own column still read "City, ST".
  rowToEvent(r: any): LoggedEvent {
    return splitEventCity({
      id: r.id,
      input: r.input ?? '',
      name: r.name,
      year: r.year ?? undefined,
      month: r.month ?? undefined,
      startDate: r.start_date ?? undefined,
      endDate: r.end_date ?? undefined,
      venue: r.venue ?? undefined,
      city: r.city ?? undefined,
      region: r.region ?? undefined,
      country: r.country ?? undefined,
      sources: r.sources ?? {},
      details: r.details ?? { status: 'pending', candidates: [], notes: [] },
      lineupJobId: r.lineup_job_id ?? undefined,
      editionId: r.edition_id ?? undefined,
      seen: r.seen ?? [],
      kind: r.kind ?? undefined,
      format: r.format ?? undefined,
      series: r.series ?? undefined,
      ...(r.series_slug ? { seriesSlug: r.series_slug } : {}),
      weekend: r.weekend ?? undefined,
      attendance: r.attendance ?? undefined,
      weather: r.weather ?? undefined,
      daysAttended: r.days_attended ?? [],
      companions: r.companions ?? [],
      rating: r.rating ?? undefined,
      ticketPrice: r.ticket_price ?? undefined,
      ...(r.ticket_currency ? { ticketCurrency: r.ticket_currency } : {}),
      notes: r.notes ?? undefined,
      personIds: r.person_ids?.length ? r.person_ids : undefined,
      captured: r.captured ?? undefined,
      overrides: r.overrides && Object.keys(r.overrides).length ? r.overrides : undefined,
      refs:
        r.companion_ids != null
          ? { venueId: r.venue_id ?? null, placeId: r.place_id ?? null, seriesId: r.series_id ?? null, companionIds: r.companion_ids }
          : undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      deletedAt: r.deleted_at ?? undefined,
    });
  }

  // A save never touches deleted_at: only delete and restore change it.
  async putEvent(e: LoggedEvent) {
    await this.putEvents([e]);
  }

  async putEvents(list: LoggedEvent[]) {
    if (!list.length) return;
    const before = await this.priorEvents(list.map((e) => e.id));
    // A bulk upsert fills a column one row leaves out with null for that row, and some columns are written only
    // when set (overrides, captured, person_ids, refs). So rows go up in groups that share the same columns.
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const row of list.map((e) => this.stamp(this.eventToRow(e)) as Record<string, unknown>)) {
      const key = Object.keys(row).sort().join(',');
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const rows of groups.values()) this.check(await this.own('logged_events').upsert(rows), 'putEvents');
    // Dual-write normalized logged_event_sets (0093) only for events whose seen[] changed.
    // Metadata-only saves trigger zero logged_event_sets calls.
    const seenChanged = list.filter((e) => {
      const prev = before.get(e.id);
      return prev ? JSON.stringify(prev.seen ?? []) !== JSON.stringify(e.seen ?? []) : (e.seen?.length ?? 0) > 0;
    });
    if (seenChanged.length) await this.syncLoggedEventSets(seenChanged);
    const now = new Date().toISOString();
    await this.writeActivity(
      list.flatMap((e) => {
        const {
          seriesKind: _seriesKind,
          editionSubtitle: _editionSubtitle,
          tourStop: _tourStop,
          fromEmail: _fromEmail,
          dateConfirmed: _dateConfirmed,
          ...cleanAfter
        } = splitEventCity(e);
        return diffEvent(before.get(e.id) ?? null, cleanAfter, isCiphertext);
      }),
      now,
    );
  }

  async getEvent(id: string) {
    const r = this.check(
      await this.mine(this.own('logged_events_full').select('*').eq('id', id).is('deleted_at', null)).maybeSingle(),
      'getEvent',
    );
    return r ? this.rowToEvent(r) : null;
  }

  async listEvents() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('logged_events_full').select('*').is('deleted_at', null)).order('id').range(from, to),
      'listEvents',
    );
    return rows.map((r: any) => this.rowToEvent(r));
  }

  // Hybrid read RPC (0098) bundling slim events, grouped sets, edition headers (with series/brands),
  // venue formats, tour siblings, lineup facts, and job summaries (no candidate JSONB) in 1 subrequest.
  async getMemberEventsBundle(): Promise<MemberEventsBundle | null> {
    const client = this.scope?.db ?? this.db;
    if (typeof (client as any).rpc !== 'function') return null;
    const res = await client.rpc('get_member_events_bundle', {
      p_user_id: this.scope?.userId ?? null,
    });
    if (res.error) {
      throw dbError(res.error, `Supabase getMemberEventsBundle failed: ${res.error.message}`);
    }
    const raw = res.data as any;
    if (!raw || typeof raw !== 'object') return null;
    const events: LoggedEvent[] = (Array.isArray(raw.events) ? raw.events : []).map((r: any) => ({
      ...this.rowToEvent(r),
      fromEmail: Boolean(r.from_email),
      dateConfirmed: Boolean(r.date_confirmed),
    }));
    const headers: EditionHeader[] = (Array.isArray(raw.headers) ? raw.headers : []).map((r: any) => toEditionHeader(r));
    const venueFormats = new Map<string, VenueFormatInfo>();
    for (const r of Array.isArray(raw.venueFormats) ? raw.venueFormats : []) {
      if (r.default_format || r.setting) {
        venueFormats.set(r.id, {
          id: r.id,
          ...(r.default_format ? { defaultFormat: r.default_format } : {}),
          ...(r.setting ? { setting: r.setting } : {}),
        });
      }
    }
    const tourSiblings = new Map<string, TourStopSibling[]>();
    for (const r of Array.isArray(raw.tourSiblings) ? raw.tourSiblings : []) {
      const list = tourSiblings.get(r.series_slug) ?? [];
      list.push({
        id: r.id,
        seriesSlug: r.series_slug,
        ...(r.start_date ? { startDate: r.start_date } : {}),
        ...(r.city ? { city: r.city } : {}),
        ...(r.venue ? { venue: r.venue } : {}),
        ...(r.format ? { format: r.format } : {}),
        ...(r.cancelled === true ? { cancelled: true } : {}),
      });
      tourSiblings.set(r.series_slug, list);
    }
    const byEdition: Record<string, LineupFacts> = {};
    for (const h of headers) byEdition[h.id] = { acts: 0, clashfinder: false };
    for (const f of Array.isArray(raw.lineupFacts) ? raw.lineupFacts : []) {
      byEdition[f.edition_id] = { acts: Number(f.act_count ?? 0), clashfinder: Boolean(f.has_clashfinder) };
    }
    const jobSummaries = (Array.isArray(raw.jobs) ? raw.jobs : []).map((r: any) => ({
      id: r.id,
      ...(r.event_id ? { eventId: r.event_id } : {}),
      status: r.status as LookupJob['status'],
      ...(r.waiting_reason ? { waitingReason: r.waiting_reason } : {}),
      ...(r.next_attempt_at ? { nextAttemptAt: r.next_attempt_at } : {}),
      actCount: Number(r.act_count ?? 0),
    }));
    return { events, headers, venueFormats, tourSiblings, byEdition, jobSummaries };
  }

  // Slim list projection (0091) for GET /api/events. Omits sources/captured/input and trims resolved details.
  // Falls back to listEvents() during the brief deploy window before migration 0091 is applied.
  async listEventSummaries(): Promise<LoggedEvent[]> {
    const rows: any[] = [];
    for (let from = 0; ; from += 1000) {
      const res = await this.mine(this.own('logged_events_slim').select('*')).order('id').range(from, from + 999);
      if (res.error) {
        if (from === 0 && (res.error.code === '42P01' || res.error.code === 'PGRST205' || /logged_events_slim/i.test(res.error.message ?? ''))) {
          return this.listEvents();
        }
        throw dbError(res.error, `Supabase listEventSummaries failed: ${res.error.message}`);
      }
      const page = res.data ?? [];
      rows.push(...page);
      if (page.length < 1000) break;
    }
    return rows.map((r: any) => ({
      ...this.rowToEvent(r),
      fromEmail: Boolean(r.from_email),
      dateConfirmed: Boolean(r.date_confirmed),
    }));
  }

  async latestAutoLinkWatermark(): Promise<{ editionUpdatedAt: string | null; eventUpdatedAt: string | null }> {
    const [edRes, evRes] = await Promise.all([
      this.db.from('event_editions').select('updated_at').order('updated_at', { ascending: false }).limit(1).maybeSingle(),
      this.db.from('logged_events').select('updated_at').is('deleted_at', null).order('updated_at', { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (edRes.error) throw dbError(edRes.error, `Supabase latestAutoLinkWatermark editions failed: ${edRes.error.message}`);
    if (evRes.error) throw dbError(evRes.error, `Supabase latestAutoLinkWatermark events failed: ${evRes.error.message}`);
    return {
      editionUpdatedAt: (edRes.data as any)?.updated_at ?? null,
      eventUpdatedAt: (evRes.data as any)?.updated_at ?? null,
    };
  }

  async listAllActiveEventsByUser(): Promise<Map<string, LoggedEvent[]>> {
    if (this.scope) return new Map();
    const out = new Map<string, LoggedEvent[]>();
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const rows = this.check(
        await this.db
          .from('logged_events_full')
          .select('*')
          .is('deleted_at', null)
          .order('id', { ascending: true })
          .range(from, from + PAGE - 1),
        'listAllActiveEventsByUser',
      );
      for (const r of rows ?? []) {
        const uid = (r as any).user_id as string | null;
        if (!uid) continue;
        const list = out.get(uid) ?? [];
        list.push(this.rowToEvent(r));
        out.set(uid, list);
      }
      if (!rows || rows.length < PAGE) break;
    }
    return out;
  }

  async listPendingResearchEvents(limit = 50): Promise<LoggedEvent[]> {
    const rows = this.check(
      await this.mine(
        this.own('logged_events_full')
          .select('*')
          .is('deleted_at', null)
          .eq('details->>status', 'pending')
          .limit(limit),
      ),
      'listPendingResearchEvents',
    );
    return (rows ?? []).map((r: any) => this.rowToEvent(r));
  }

  // Batched dual-write into public.logged_event_sets (0093). Skips silently during the brief deploy window before 0093 applies.
  private async syncLoggedEventSets(events: LoggedEvent[]) {
    const ids = events.map((e) => e.id);
    const delRes = await this.mine(this.own('logged_event_sets').delete().in('logged_event_id', ids));
    if (delRes.error) {
      if (isMissingRelation(delRes.error, 'logged_event_sets')) return;
      throw dbError(delRes.error, `Supabase syncLoggedEventSets delete failed: ${delRes.error.message}`);
    }
    const usedIds = new Set<string>();
    const rows = events.flatMap((e) =>
      seenToSetRows(e.id, e.seen ?? []).map((r) => {
        let id = r.id;
        while (usedIds.has(id)) id = randomUUID();
        usedIds.add(id);
        return this.stamp(id === r.id ? r : { ...r, id });
      }),
    );
    if (rows.length) {
      this.check(await this.own('logged_event_sets').insert(rows), 'syncLoggedEventSets insert');
    }
  }

  async listSeenArtistNames(): Promise<string[]> {
    const names: string[] = [];
    let useLegacy = false;
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.mine(
        this.own('active_logged_event_sets').select('custom_artist_name').order('id', { ascending: true }),
      ).range(from, from + 999);
      if (error) {
        if (from === 0 && isMissingRelation(error, 'active_logged_event_sets')) {
          useLegacy = true;
          break;
        }
        throw dbError(error, `Supabase listSeenArtistNames failed: ${error.message}`);
      }
      const rows = data ?? [];
      for (const r of rows) {
        if (r && typeof (r as any).custom_artist_name === 'string' && (r as any).custom_artist_name.trim()) {
          names.push((r as any).custom_artist_name.trim());
        }
      }
      if (rows.length < 1000) break;
    }
    if (!useLegacy) return names;
    // Deploy-window fallback before migration 0093 creates active_logged_event_sets.
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.mine(
        this.own('logged_events')
          .select('seen')
          .is('deleted_at', null)
          .order('id', { ascending: true }),
      ).range(from, from + 999);
      if (error) throw dbError(error, `Supabase listSeenArtistNames failed: ${error.message}`);
      const rows = data ?? [];
      for (const r of rows) {
        const seen = Array.isArray(r.seen) ? r.seen : [];
        for (const a of seen) {
          if (a && typeof a.name === 'string' && a.name.trim()) names.push(a.name.trim());
        }
      }
      if (rows.length < 1000) break;
    }
    return names;
  }

  // Delete moves the show to Recently deleted. The nightly job erases it after 90 days.
  async deleteEvent(id: string) {
    const now = new Date().toISOString();
    const r = this.check(await this.mine(this.own('logged_events').select('id').eq('id', id).is('deleted_at', null)).maybeSingle(), 'deleteEvent');
    if (!r) return;
    this.check(await this.mine(this.own('logged_events').update({ deleted_at: now }).eq('id', id)), 'deleteEvent');
    await this.writeActivity([{ eventId: id, action: 'delete', field: null, before: null, after: null, sensitive: false }], now);
  }

  async restoreEvent(id: string) {
    const now = new Date().toISOString();
    const r = this.check(await this.mine(this.own('logged_events').select('id').eq('id', id).not('deleted_at', 'is', null)).maybeSingle(), 'restoreEvent');
    if (!r) return false;
    this.check(await this.mine(this.own('logged_events').update({ deleted_at: null }).eq('id', id)), 'restoreEvent');
    await this.writeActivity([{ eventId: id, action: 'restore', field: null, before: null, after: null, sensitive: false }], now);
    return true;
  }

  async eraseDeletedEvent(id: string) {
    const rows = this.check(await this.mine(this.own('logged_events').delete().eq('id', id).not('deleted_at', 'is', null).select('id')), 'eraseDeletedEvent');
    return (rows ?? []).length > 0;
  }

  async emptyTrash() {
    const rows = this.check(await this.mine(this.own('logged_events').delete().not('deleted_at', 'is', null).select('id')), 'emptyTrash');
    return (rows ?? []).length;
  }

  async listDeletedEvents() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('logged_events_full').select('*').not('deleted_at', 'is', null)).order('id').range(from, to),
      'listDeletedEvents',
    );
    return rows.map((r: any) => this.rowToEvent(r));
  }

  // Erases Recently deleted shows older than the cutoff. Run by the nightly job, never from a member's scope.
  async purgeDeletedEvents(olderThan: string) {
    if (this.scope) return 0;
    const rows = this.check(await this.own('logged_events').delete().not('deleted_at', 'is', null).lt('deleted_at', olderThan).select('id'), 'purgeDeletedEvents');
    return (rows ?? []).length;
  }

  async listActivity(limit: number): Promise<ActivityEntry[]> {
    const rows = this.check(await this.mine(this.own('activity_log').select('id,event_id,action,field,before_value,after_value,sensitive,created_at').order('created_at', { ascending: false }).limit(limit)), 'listActivity');
    return (rows ?? []).map((r: any) => ({
      id: r.id,
      eventId: r.event_id ?? null,
      action: r.action,
      field: r.field ?? null,
      before: r.before_value ?? null,
      after: r.after_value ?? null,
      sensitive: Boolean(r.sensitive),
      at: r.created_at,
    }));
  }

  async listActivityPage(query: ActivityPageQuery): Promise<ActivityPageResult> {
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.min(Math.max(query.limit || 25, 1), 200);
    const asc = query.sort === 'asc';
    let q = this.mine(
      this.own('activity_log').select('id,event_id,action,field,before_value,after_value,sensitive,created_at', { count: 'exact' }),
    );
    if (query.action) q = q.eq('action', query.action);
    if (query.eventId) q = q.eq('event_id', query.eventId);
    const fq = query.fieldQuery?.trim();
    const ids = (query.eventIds ?? []).filter(Boolean);
    if (fq || ids.length > 0) {
      const clauses: string[] = [];
      if (fq) {
        const safe = fq.replace(/[,()]/g, '');
        if (safe) clauses.push(`field.ilike.%${safe}%`);
      }
      if (ids.length > 0) {
        clauses.push(`event_id.in.(${ids.map((id) => `"${id.replace(/"/g, '')}"`).join(',')})`);
      }
      if (clauses.length > 0) q = q.or(clauses.join(','));
    }
    const res = await q.order('created_at', { ascending: asc }).range(offset, offset + limit - 1);
    const rows = this.check(res, 'listActivityPage') ?? [];
    const total = typeof res.count === 'number' ? res.count : offset + rows.length;
    return {
      activity: rows.map((r: any) => ({
        id: r.id,
        eventId: r.event_id ?? null,
        action: r.action,
        field: r.field ?? null,
        before: r.before_value ?? null,
        after: r.after_value ?? null,
        sensitive: Boolean(r.sensitive),
        at: r.created_at,
      })),
      total,
      hasMore: offset + rows.length < total,
    };
  }

  // Erases Log rows older than the cutoff. Run by the nightly job; a member's scope never erases the Log.
  async purgeActivity(olderThan: string) {
    if (this.scope) return 0;
    const rows = this.check(await this.own('activity_log').delete().lt('created_at', olderThan).select('id'), 'purgeActivity');
    return (rows ?? []).length;
  }

  private async priorEvents(ids: string[]) {
    const out = new Map<string, LoggedEvent>();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const rows = this.check(
        await this.mine(this.own('logged_events_full').select('*').in('id', chunk).limit(200)),
        'priorEvents',
      );
      for (const r of rows ?? []) out.set((r as any).id as string, this.rowToEvent(r));
    }
    return out;
  }

  // The Log rows for one save or one delete. Field values for sensitive fields are already blank in the draft.
  private async writeActivity(drafts: ActivityDraft[], at: string) {
    if (!drafts.length) return;
    const rows = drafts.map((d) =>
      this.stamp({
        event_id: d.eventId,
        action: d.action,
        field: d.field,
        before_value: d.before ?? null,
        after_value: d.after ?? null,
        sensitive: d.sensitive,
        created_at: at,
      }),
    );
    this.check(await this.own('activity_log').insert(rows), 'activity log');
  }

  // email_imports (0004) is optional: the app starts without it and only
  // email import asks for the migration.
  async listImports() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('email_imports').select('data')).order('id').range(from, to),
      'listImports (apply 0004_email_imports.sql)',
    );
    return rows.map((r: any) => r.data as EmailImport);
  }

  async listImportsByEvent(eventId: string): Promise<EmailImport[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.mine(this.own('email_imports').select('data').eq('status', 'added').eq('data->>eventId', eventId)).order('id').range(from, to),
      'listImportsByEvent (apply 0004_email_imports.sql)',
    );
    return rows.map((r: any) => r.data as EmailImport);
  }

  async putImports(rows: EmailImport[]) {
    if (!rows.length) return;
    this.check(
      await this.own('email_imports').upsert(
        rows.map((r) => this.stamp({ id: r.id, key: r.key, status: r.status, start_date: r.startDate ?? null, data: r, updated_at: r.updatedAt })),
      ),
      'putImports (apply 0004_email_imports.sql)',
    );
  }

  // app_settings (0006) is optional too: only "Check email" needs it.
  async getSetting<T>(key: string) {
    if (this.scope) {
      const own = this.check(
        await this.own('user_settings').select('data').eq('user_id', this.scope.userId).eq('key', key).maybeSingle(),
        'getSetting (apply 0017_members_and_user_id.sql)',
      );
      if (own) return (own as any).data as T;
      // The owner's settings from before multi-user live in app_settings.
      if (this.scope.role !== 'owner') return null;
    }
    const row = this.check(
      await this.db.from('app_settings').select('data').eq('key', key).maybeSingle(),
      'getSetting (apply 0006_app_settings.sql)',
    );
    return row ? ((row as any).data as T) : null;
  }

  async putSetting<T>(key: string, data: T) {
    if (data === null || data === undefined) {
      if (this.scope) {
        this.check(
          await this.own('user_settings').delete().eq('user_id', this.scope.userId).eq('key', key),
          'putSetting (apply 0017_members_and_user_id.sql)',
        );
        return;
      }
      this.check(
        await this.db.from('app_settings').delete().eq('key', key),
        'putSetting (apply 0006_app_settings.sql)',
      );
      return;
    }
    if (this.scope) {
      this.check(
        await this.own('user_settings').upsert({ user_id: this.scope.userId, key, data, updated_at: new Date().toISOString() }),
        'putSetting (apply 0017_members_and_user_id.sql)',
      );
      return;
    }
    this.check(
      await this.db.from('app_settings').upsert({ key, data, updated_at: new Date().toISOString() }),
      'putSetting (apply 0006_app_settings.sql)',
    );
  }

  async listUserSettingsByKeys(keys: string[]): Promise<Array<{ userId: string; key: string; data: unknown }>> {
    if (!keys.length) return [];
    const out: Array<{ userId: string; key: string; data: unknown }> = [];
    for (let from = 0; ; from += 1000) {
      const page = this.check(
        await this.db.from('user_settings').select('user_id, key, data').in('key', keys).order('user_id').order('key').range(from, from + 999),
        'listUserSettingsByKeys (apply 0017_members_and_user_id.sql)',
      ) as any[] | null;
      for (const r of page ?? []) out.push({ userId: r.user_id, key: r.key, data: r.data });
      if ((page ?? []).length < 1000) break;
    }
    return out;
  }

  async listPendingResearchUserIds(): Promise<string[]> {
    const rows = this.check(
      await this.db
        .from('logged_events')
        .select('user_id')
        .is('deleted_at', null)
        .eq('details->>status', 'pending')
        .limit(500),
      'listPendingResearchUserIds',
    ) as any[] | null;
    return [...new Set((rows ?? []).map((r: any) => r.user_id).filter((id: unknown): id is string => typeof id === 'string' && id.length > 0))];
  }

  // share_links (0015) is optional: only the share page needs it.
  async listShareLinks() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('share_links').select('*')).order('id').range(from, to),
      'listShareLinks (apply 0015_share_links.sql)',
    );
    return rows.map(rowToShareLink);
  }

  async getShareLinkByHash(codeHash: string) {
    const r = this.check(
      await this.mine(this.own('share_links').select('*').eq('code_hash', codeHash)).maybeSingle(),
      'getShareLinkByHash (apply 0015_share_links.sql)',
    );
    return r ? rowToShareLink(r) : null;
  }

  async putShareLink(l: ShareLink) {
    this.check(
      await this.own('share_links').upsert(
        this.stamp({
          id: l.id,
          code_hash: l.codeHash,
          settings: l.settings,
          created_at: l.createdAt,
          revoked_at: l.revokedAt ?? null,
          ...(l.userId ? { user_id: l.userId } : {}),
        }),
      ),
      'putShareLink (apply 0015_share_links.sql)',
    );
  }

  // Only the named columns are read, so private fields never leave the
  // database for the share page.
  async listShareEvents() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('logged_events_full').select(SHARE_EVENT_COLUMNS.join(',')).is('deleted_at', null)).order('id').range(from, to),
      'listShareEvents',
    );
    return rows.map((r: any) => this.rowToEvent(r));
  }
}
