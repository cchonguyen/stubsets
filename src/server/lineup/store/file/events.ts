import type { LoggedEvent } from '../../../events/types';
import { splitEventCity } from '../../../events/regions';
import type { EmailImport } from '../../../events/email/types';
import { diffEvent, type ActivityDraft } from '../../../events/activityLog';
import { isCiphertext } from '../../../auth/vault';
import { checkEventRefs } from '../../../entities/integrity';
import { shareEventOnly, type ShareLink } from '../../../share/types';
import type { ActivityPageQuery } from '../types';
import { clone, FileRepoBase, type FileState } from './shared';

export class FileEventsRepo extends FileRepoBase {
  async putEvent(event: LoggedEvent) {
    await this.putEvents([event]);
  }

  async putEvents(events: LoggedEvent[]) {
    return this.putEventsFor(undefined, events);
  }

  async putEventsFor(uid: string | undefined, events: LoggedEvent[]) {
    const state = await this.load();
    // The foreign keys Supabase has on venue_id, place_id and series_id,
    // plus the IDs inside companions and seen that it cannot check.
    const entities = new Map(Object.entries(this.holder(state, uid).entities ?? {}));
    for (const e of events) checkEventRefs(entities, e);
    const now = new Date().toISOString();
    for (const e of events) {
      const prior = state.events[e.id];
      const { seriesKind: _seriesKind, editionSubtitle: _editionSubtitle, tourStop: _tourStop, ...cleanEvent } = splitEventCity(e);
      // A save never undeletes a show: deletedAt is only changed by delete and restore.
      state.events[e.id] = clone({ ...cleanEvent, deletedAt: prior?.deletedAt });
      this.logActivity(state, uid, diffEvent(prior ? splitEventCity(prior) : null, cleanEvent, isCiphertext), now);
    }
    await this.save();
  }

  async getEvent(id: string) {
    const ev = (await this.load()).events[id];
    return ev && !ev.deletedAt ? clone(splitEventCity(ev)) : null;
  }

  async listEvents() {
    return clone(Object.values((await this.load()).events).filter((e) => !e.deletedAt).map((e) => splitEventCity(e)));
  }

  async listSeenArtistNames(): Promise<string[]> {
    const events = Object.values((await this.load()).events);
    return events
      .filter((e) => !e.deletedAt)
      .flatMap((e) => (e.seen ?? []).map((a) => a?.name).filter((n): n is string => typeof n === 'string' && Boolean(n.trim())).map((n) => n.trim()));
  }

  // Delete moves the show to Recently deleted. Nothing is erased until the nightly purge.
  async deleteEvent(id: string) {
    return this.deleteEventFor(undefined, id);
  }

  async restoreEvent(id: string) {
    return this.restoreEventFor(undefined, id);
  }

  async eraseDeletedEvent(id: string) {
    return this.eraseDeletedEventFor(undefined, id);
  }

  async emptyTrash() {
    return this.emptyTrashFor(undefined);
  }

  async listActivity(limit: number) {
    return this.listActivityFor(undefined, limit);
  }

  async listActivityPage(query: ActivityPageQuery) {
    return this.listActivityPageFor(undefined, query);
  }

  async deleteEventFor(uid: string | undefined, id: string) {
    const state = await this.load();
    const ev = state.events[id];
    if (!ev || ev.deletedAt) return;
    const now = new Date().toISOString();
    ev.deletedAt = now;
    this.logActivity(state, uid, [{ eventId: id, action: 'delete', field: null, before: null, after: null, sensitive: false }], now);
    await this.save();
  }

  async restoreEventFor(uid: string | undefined, id: string) {
    const state = await this.load();
    const ev = state.events[id];
    if (!ev?.deletedAt) return false;
    delete ev.deletedAt;
    this.logActivity(state, uid, [{ eventId: id, action: 'restore', field: null, before: null, after: null, sensitive: false }], new Date().toISOString());
    await this.save();
    return true;
  }

  async listDeletedEvents() {
    return clone(Object.values((await this.load()).events).filter((e) => e.deletedAt).map((e) => splitEventCity(e)));
  }

  async eraseDeletedEventFor(_uid: string | undefined, id: string) {
    const state = await this.load();
    if (!state.events[id]?.deletedAt) return false;
    delete state.events[id];
    await this.save();
    return true;
  }

  async emptyTrashFor(_uid: string | undefined) {
    const state = await this.load();
    let removed = 0;
    for (const [id, ev] of Object.entries(state.events)) {
      if (ev.deletedAt) {
        delete state.events[id];
        removed++;
      }
    }
    if (removed) await this.save();
    return removed;
  }

  // Erase Recently deleted shows older than the cutoff. Their Log rows stay until their own purge.
  async purgeDeletedEvents(olderThan: string) {
    const state = await this.load();
    let purged = 0;
    for (const [id, ev] of Object.entries(state.events)) {
      if (ev.deletedAt && ev.deletedAt < olderThan) {
        delete state.events[id];
        purged++;
      }
    }
    if (purged) await this.save();
    return purged;
  }

  // Erase Log rows older than the cutoff. Run by the nightly job, across every member.
  async purgeActivity(olderThan: string) {
    const state = await this.load();
    const rows = state.activity ?? [];
    const kept = rows.filter((r) => r.at >= olderThan);
    if (kept.length === rows.length) return 0;
    state.activity = kept;
    await this.save();
    return rows.length - kept.length;
  }

  async listActivityFor(uid: string | undefined, limit: number) {
    const rows = ((await this.load()).activity ?? []).filter((r) => (uid === undefined ? true : r.userId === uid));
    // Rows written in the same millisecond keep their write order, newest first.
    const newestFirst = rows.map((r, i) => ({ r, i })).sort((a, b) => b.r.at.localeCompare(a.r.at) || b.i - a.i);
    return clone(newestFirst.map((x) => x.r).slice(0, limit));
  }

  async listActivityPageFor(uid: string | undefined, query: ActivityPageQuery) {
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.min(Math.max(query.limit || 25, 1), 200);
    const asc = query.sort === 'asc';
    const fq = query.fieldQuery?.trim().toLowerCase() ?? '';
    const eventIdSet = query.eventIds ? new Set(query.eventIds) : null;
    const rows = ((await this.load()).activity ?? []).filter((r) => {
      if (uid !== undefined && r.userId !== uid) return false;
      if (query.action && r.action !== query.action) return false;
      if (query.eventId && r.eventId !== query.eventId) return false;
      if (fq || eventIdSet) {
        const matchesField = fq ? (r.field ?? '').toLowerCase().includes(fq) || r.action.toLowerCase().includes(fq) : false;
        const matchesEvent = eventIdSet ? Boolean(r.eventId && eventIdSet.has(r.eventId)) : false;
        if (!matchesField && !matchesEvent) return false;
      }
      return true;
    });
    const ordered = rows
      .map((r, i) => ({ r, i }))
      .sort((a, b) => (asc ? a.r.at.localeCompare(b.r.at) || a.i - b.i : b.r.at.localeCompare(a.r.at) || b.i - a.i));
    const page = ordered.slice(offset, offset + limit).map((x) => x.r);
    return { activity: clone(page), total: ordered.length, hasMore: offset + page.length < ordered.length };
  }

  private logActivity(state: FileState, uid: string | undefined, drafts: ActivityDraft[], at: string) {
    state.activity ??= [];
    drafts.forEach((d, i) => {
      state.activity!.push({ ...d, id: `${at}-${state.activity!.length}-${i}`, at, userId: uid ?? null });
    });
  }

  async listImports() {
    return clone(Object.values((await this.load()).imports));
  }

  async putImports(rows: EmailImport[]) {
    const state = await this.load();
    for (const row of rows) state.imports[row.id] = clone(row);
    await this.save();
  }

  async getSetting<T>(key: string) {
    const v = (await this.load()).settings?.[key];
    return v === undefined ? null : clone(v as T);
  }

  async putSetting<T>(key: string, data: T) {
    const state = await this.load();
    state.settings = { ...state.settings, [key]: clone(data) };
    await this.save();
  }

  async listPendingResearchUserIds(): Promise<string[]> {
    const state = await this.load();
    const owners = (await this.ownersState()).owners;
    const ids = new Set<string>();
    for (const ev of Object.values(state.events)) {
      if (ev.details.status !== 'pending') continue;
      const uid = owners[`event:${ev.id}`];
      if (uid) ids.add(uid);
    }
    return [...ids];
  }

  async listShareLinks() {
    return clone(Object.values((await this.load()).shareLinks ?? {}));
  }

  async getShareLinkByHash(codeHash: string) {
    const link = Object.values((await this.load()).shareLinks ?? {}).find((l) => l.codeHash === codeHash);
    return link ? clone(link) : null;
  }

  async putShareLink(link: ShareLink) {
    const state = await this.load();
    state.shareLinks = { ...(state.shareLinks ?? {}), [link.id]: clone(link) };
    await this.save();
  }

  async listShareEvents() {
    return (await this.listEvents()).map(shareEventOnly);
  }
}
