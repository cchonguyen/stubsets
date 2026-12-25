import type { CandidateSource, SetTime } from '../lineup/types';

// When and where an act played, as its sources time it (Clashfinder gives
// stage, start and end). Read only from cited sources; an act with no timed
// source has no set time. Browser-safe: the event view uses it.

// Normalize structured set times: strip empty fields, dedupe by (start, stage, day), sort chronologically.
export function normalizeSchedule(sets: SetTime[]): SetTime[] {
  const out: SetTime[] = [];
  for (const raw of sets) {
    if (!raw || typeof raw !== 'object') continue;
    const day = raw.day?.trim() || undefined;
    const stage = raw.stage?.trim() || undefined;
    const start = raw.start?.trim() || undefined;
    const end = raw.end?.trim() || undefined;
    if (!day && !stage && !start && !end) continue;
    if (out.some((x) => (x.start ?? '') === (start ?? '') && (x.stage ?? '') === (stage ?? '') && (x.day ?? '') === (day ?? ''))) continue;
    const item: SetTime = {};
    if (day) item.day = day;
    if (stage) item.stage = stage;
    if (start) item.start = start;
    if (end) item.end = end;
    out.push(item);
  }
  return out.sort(
    (a, b) =>
      (a.start ?? '').localeCompare(b.start ?? '') ||
      (a.day ?? '').localeCompare(b.day ?? '') ||
      (a.stage ?? '').localeCompare(b.stage ?? ''),
  );
}

export function scheduleFromSources(sources: CandidateSource[]): SetTime[] {
  const all: SetTime[] = [];
  for (const s of sources) {
    for (const set of s.sets ?? []) all.push(set);
  }
  return normalizeSchedule(all);
}

export function mergeSchedules(a?: SetTime[], b?: SetTime[]): SetTime[] | undefined {
  const merged = normalizeSchedule([...(a ?? []), ...(b ?? [])]);
  return merged.length ? merged : undefined;
}

export function actSets(perf: { schedule?: SetTime[]; sources?: CandidateSource[] }): SetTime[] {
  if (perf.schedule?.length) return normalizeSchedule(perf.schedule);
  return scheduleFromSources(perf.sources ?? []);
}

const clock = (t?: string) => t?.match(/[ T](\d{2}:\d{2})/)?.[1];

// "Kinetic Field · Sat 19:00–20:15"; the day is left out for a one-day event.
export function setLabel(set: SetTime, withDay: boolean): string {
  const start = clock(set.start);
  const end = clock(set.end);
  const time = start ? (end ? `${start}–${end}` : start) : '';
  const day =
    withDay && set.day
      ? new Date(`${set.day}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short' })
      : '';
  return [set.stage, [day, time].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
}

// Short time for a lineup chip: "Fri 19:00", or "19:00" for a one-day event.
// Several sets read "Fri 19:00 +1". No timed source, no label.
export function chipTime(sets: SetTime[], withDay: boolean): string | undefined {
  const first = sets.find((s) => clock(s.start));
  if (!first) return undefined;
  const day =
    withDay && first.day
      ? new Date(`${first.day}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short' })
      : '';
  const more = sets.filter((s) => clock(s.start)).length - 1;
  return [day, clock(first.start), more > 0 ? `+${more}` : ''].filter(Boolean).join(' ');
}

// Timed acts first, by earliest start; untimed acts keep their order after them.
// Leaves the list as it is when nothing is timed.
export function byStartTime<T>(items: T[], startOf: (item: T) => string | undefined): T[] {
  const starts = items.map(startOf);
  if (!starts.some(Boolean)) return items;
  return items
    .map((item, i) => ({ item, i, start: starts[i] }))
    .sort((a, b) => (a.start && b.start ? a.start.localeCompare(b.start) || a.i - b.i : a.start ? -1 : b.start ? 1 : a.i - b.i))
    .map((x) => x.item);
}
