import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Heart, MapPin, Sparkles, X } from 'lucide-react';
import type { LoggedEvent } from '../services/lineupApi';
import type { ArtistSummary } from '../services/artists';
import { eventYear, placeLabel, whenLabel } from '../services/format';
import { cityWithRegion } from '../server/events/regions';
import { eventScale } from '../server/events/scale';
import { formatGroupOf } from '../shared/formats';
import { resolveArtistPortraits, type MemberPortraitsResponse } from '../services/portraits';
import { EventTitle } from './EventTitle';
import { FORMAT_GROUP_COLOR, FormatPictograph } from './ui/ConcertIcons';
import { PhotoBanner } from './ui/PhotoBanner';
import { PostIt } from './ui/PostIt';
import { SetPill } from './SetTypePicker';
import { setTypeOf } from '../shared/setTypes';

interface Props {
  artist: ArtistSummary;
  portraits?: MemberPortraitsResponse;
  onOpenEvent: (id: string) => void;
  onClose: () => void;
  /** Genre and orbit pills, as the Artists list shows them. */
  extras?: ReactNode;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// One show for a post-it: the year, then venue and city.
function ShowNote({ label, event, tilt, tone }: { label: string; event?: LoggedEvent; tilt: number; tone: 'paper' | 'second' | 'accent' }) {
  const year = event ? eventYear(event) : null;
  const place = event ? placeLabel(event) : null;
  return (
    <PostIt tilt={tilt} tone={tone} className="h-full min-w-0 !px-3 !py-4 sm:!px-4">
      <div className="font-mono text-xs [overflow-wrap:anywhere]">{label}</div>
      <div className="poster-head mt-1 text-3xl leading-none tabular-nums sm:text-4xl">{year ?? '—'}</div>
      {place && <div className="mt-1 text-xs leading-snug [overflow-wrap:anywhere]">{place}</div>}
    </PostIt>
  );
}

// The artist page (docs/specs/artist-photo-showcase.md §3): a photo banner with the name, three counts,
// a career loyalty timeline, city breakdown, and every show you went to with this act, oldest first.
// Full screen on a phone, a wide sheet above that. All counts come from the member's own events (ArtistSummary).
export function ArtistPage({ artist: a, portraits, onOpenEvent, onClose, extras }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', key, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', key, true);
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, [onClose]);

  const photo = useMemo(() => resolveArtistPortraits({ key: a.key, name: a.name }, portraits, { size: 256 }), [a.key, a.name, portraits]);
  const urlLg = photo.mode === 'single' ? photo.items[0]?.urlLg : undefined;

  // Events arrive newest first with undated last. The list reads oldest first, undated at the end.
  const dated = useMemo(() => a.events.filter((e) => eventYear(e) !== null), [a.events]);
  const undated = useMemo(() => a.events.filter((e) => eventYear(e) === null), [a.events]);
  const first = dated[dated.length - 1];
  const latest = dated[0];
  const shows = useMemo(() => [...dated].reverse().concat(undated), [dated, undated]);
  const times = a.events.length;
  const cities = a.cities.length;

  // Stored seen entries for this artist on a given event.
  const entriesAt = (e: LoggedEvent) => e.seen.filter((s) => s.key === a.key);
  const setAt = (e: LoggedEvent) => entriesAt(e).find((s) => s.set)?.set;
  const special = a.events.filter((e) => setTypeOf(setAt(e))).length;

  // Year-by-year loyalty cadence across the artist's active span.
  const yearTrack = useMemo(() => {
    const byYear = new Map<number, number>();
    for (const e of dated) {
      const y = eventYear(e);
      if (y !== null) byYear.set(y, (byYear.get(y) ?? 0) + 1);
    }
    const activeYears = [...byYear.keys()].sort((x, y) => x - y);
    if (activeYears.length < 2) return null;
    const minY = activeYears[0];
    const maxY = activeYears[activeYears.length - 1];
    const span = maxY - minY + 1;
    // Render continuous calendar ticks up to 16 years; above that show active years only so labels stay legible.
    const cols =
      span <= 16
        ? Array.from({ length: span }, (_, i) => ({ year: minY + i, count: byYear.get(minY + i) ?? 0 }))
        : activeYears.map((y) => ({ year: y, count: byYear.get(y) ?? 0 }));
    const maxCount = Math.max(1, ...cols.map((c) => c.count));
    return { cols, maxCount, activeCount: activeYears.length, span, minY, maxY };
  }, [dated]);

  // City frequency breakdown from the member's own events.
  const cityCounts = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    for (const e of a.events) {
      const label = cityWithRegion(e.city, e.region);
      if (!label) continue;
      const k = label.toLowerCase();
      const prev = map.get(k);
      if (prev) prev.count += 1;
      else map.set(k, { label, count: 1 });
    }
    return [...map.values()].sort((x, y) => y.count - x.count || x.label.localeCompare(y.label));
  }, [a.events]);

  const distinctVenues = useMemo(
    () => new Set(a.events.map((e) => e.venue?.trim().toLowerCase()).filter(Boolean)).size,
    [a.events],
  );

  return (
    <div className="fixed inset-0 z-50">
      <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="absolute inset-0 hidden cursor-default bg-black/60 sm:block" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={a.name}
        tabIndex={-1}
        className="absolute inset-0 flex flex-col overflow-y-auto overscroll-contain bg-surface-1 pb-[env(safe-area-inset-bottom)] focus:outline-none sm:inset-x-auto sm:inset-y-[4vh] sm:left-1/2 sm:w-[min(960px,92vw)] sm:-translate-x-1/2 sm:rounded-card sm:border sm:border-line sm:shadow-2xl"
      >
        <div className="relative shrink-0">
          <PhotoBanner src={urlLg} minHeight={340}>
            <h2 className="poster-head m-0 break-words text-[clamp(52px,11vw,120px)] leading-[0.95]">{a.name}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-xs">
              <span className="rounded-control bg-black/45 px-2 py-0.5 text-white/95 backdrop-blur-xs">
                {times === 0 && a.guestAt.length > 0
                  ? 'Surprise guest appearances only'
                  : cities > 0
                    ? `Seen in ${plural(cities, 'city', 'cities')}`
                    : `Seen ${plural(times, 'time')}`}
              </span>
              {distinctVenues > 1 && (
                <span className="rounded-control bg-black/40 px-2 py-0.5 text-white/85 backdrop-blur-xs">
                  {plural(distinctVenues, 'venue')}
                </span>
              )}
              {a.favourites > 0 && (
                <span className="inline-flex items-center gap-1 rounded-control bg-second px-2 py-0.5 font-semibold text-on-second">
                  <Heart className="h-3 w-3 fill-current" aria-hidden="true" />
                  {plural(a.favourites, 'fav set')}
                </span>
              )}
              {a.headlined > 0 && (
                <span className="rounded-control bg-black/40 px-2 py-0.5 text-white/85 backdrop-blur-xs">
                  {plural(a.headlined, 'headline set')}
                </span>
              )}
            </div>
          </PhotoBanner>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="absolute right-3 top-3 inline-flex h-11 w-11 items-center justify-center rounded-full bg-black/45 text-white hover:bg-black/65 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent sm:h-9 sm:w-9"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-6 px-[clamp(18px,4vw,40px)] py-6">
          <div className="grid grid-cols-3 gap-3 sm:gap-5">
            <PostIt tilt={-1.25} tone="paper" className="h-full min-w-0 !px-3 !py-4 sm:!px-4">
              <div className="font-mono text-xs [overflow-wrap:anywhere]">Times seen</div>
              <div className="poster-head mt-1 text-3xl leading-none tabular-nums sm:text-4xl">{times}</div>
              {a.sets > times && <div className="mt-1 text-xs">{plural(a.sets, 'total set')}</div>}
              {special > 0 && <div className="mt-0.5 text-xs">{plural(special, 'special set')}</div>}
              {a.guestAt.length > 0 && (
                <div className="mt-0.5 text-xs">{plural(a.guestAt.length, 'guest appearance')}</div>
              )}
            </PostIt>
            <ShowNote label="First show" event={first} tilt={1} tone="second" />
            <ShowNote label="Latest show" event={latest} tilt={-0.75} tone="accent" />
          </div>

          {extras}

          {/* Career Loyalty Year Track */}
          {yearTrack && (
            <section aria-label="Years seen timeline" className="rounded-card border border-line bg-surface-2 p-3.5">
              <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <h3 className="poster-head text-lg text-text">Loyalty track</h3>
                  <span className="font-mono text-[11px] tabular-nums text-text-muted">
                    {yearTrack.minY}–{yearTrack.maxY}
                  </span>
                </div>
                <span className="font-mono text-[11px] tabular-nums text-text-muted">
                  <strong className="text-text">{plural(yearTrack.activeCount, 'active year')}</strong> across a{' '}
                  {plural(yearTrack.span, 'year')} span
                </span>
              </div>
              <div className="flex items-end gap-1.5">
                {yearTrack.cols.map((c) => {
                  const isPeak = c.count === yearTrack.maxCount && c.count > 1;
                  return (
                    <div
                      key={c.year}
                      title={`${c.year}: ${plural(c.count, 'show')}`}
                      className="flex min-w-0 flex-1 flex-col items-center gap-1"
                    >
                      <span
                        className={`font-mono text-[10px] leading-none tabular-nums ${
                          c.count > 0 ? (isPeak ? 'font-bold text-second' : 'text-text-muted') : 'opacity-0'
                        }`}
                      >
                        {c.count || '0'}
                      </span>
                      <div className="flex h-10 w-full items-end bg-surface-3/65">
                        <div
                          className={`w-full ${
                            c.count === 0 ? 'h-0' : isPeak ? 'bg-second' : 'bg-accent-fill'
                          }`}
                          style={{
                            height: c.count > 0 ? `${Math.max(22, Math.round((c.count / yearTrack.maxCount) * 100))}%` : '0%',
                          }}
                        />
                      </div>
                      <span
                        className={`font-mono text-[10px] leading-none tabular-nums ${
                          c.count > 0 ? (isPeak ? 'font-bold text-second' : 'text-text-muted') : 'text-text-faint opacity-55'
                        }`}
                      >
                        {yearTrack.cols.length > 10 ? `'${String(c.year).slice(2)}` : c.year}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Cities Seen Breakdown */}
          {cityCounts.length > 1 && (
            <section aria-label="Cities seen" className="space-y-2">
              <h3 className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-widest text-text-faint">
                <MapPin className="h-3.5 w-3.5 text-second" aria-hidden="true" />
                Where you&rsquo;ve seen them
              </h3>
              <ul className="flex flex-wrap gap-1.5">
                {cityCounts.map((c, idx) => (
                  <li
                    key={c.label}
                    className={`inline-flex items-center gap-1.5 rounded-control px-2.5 py-1 text-xs ${
                      idx === 0 && c.count > 1 ? 'bg-accent-tint text-accent' : 'bg-surface-2 text-text'
                    }`}
                  >
                    <span className="font-medium">{c.label}</span>
                    {c.count > 1 && (
                      <span className="font-mono text-[10px] font-bold tabular-nums opacity-80">×{c.count}</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Surprise Guest Appearances */}
          {a.guestAt.length > 0 && (
            <section
              aria-label={`${a.name} as a surprise guest`}
              className="hatch space-y-2 rounded-card border border-line border-l-2 bg-surface-2 p-3.5"
              style={{ borderLeftColor: 'var(--la-second)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-widest text-second">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Surprise guest appearances
                </h3>
                <span className="font-mono text-[11px] tabular-nums text-text-muted">{a.guestAt.length}</span>
              </div>
              <ul className="divide-y divide-line">
                {a.guestAt.map(({ event: e, host }) => (
                  <li key={`${e.id}:${host}`}>
                    <button
                      type="button"
                      onClick={() => onOpenEvent(e.id)}
                      className="group flex min-h-11 w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2 text-left hover:bg-row-hover sm:min-h-9"
                    >
                      <span className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold text-text group-hover:text-accent">
                        <EventTitle event={e} />
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-text-muted">
                        during <strong className="font-sans font-medium text-text">{host}</strong>&rsquo;s set
                        {whenLabel(e) ? ` · ${whenLabel(e)}` : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Show History Ledger */}
          {shows.length > 0 && (
            <section aria-label={`Shows with ${a.name}`} className="space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="poster-head text-2xl text-text">Show history</h3>
                <span className="font-mono text-[10px] uppercase tracking-widest text-text-faint">
                  {plural(shows.length, 'show')} · oldest first
                </span>
              </div>
              <ol className="divide-y divide-line rounded-card border border-line bg-surface-1">
                {shows.map((e, i) => {
                  const entries = entriesAt(e);
                  const isFav = entries.some((s) => s.favourite);
                  const setKind = setAt(e);
                  const b2bPartners = [...new Set(entries.flatMap((s) => s.b2b ?? []))];
                  const alias = entries.find((s) => s.alias)?.alias;
                  const isHeadliner = entries.some((s) => s.role === 'headliner');
                  const isFest = eventScale(e).kind === 'festival';
                  const group = formatGroupOf(e.editionFormat);
                  const place = placeLabel(e);

                  return (
                    <li key={e.id}>
                      <button
                        type="button"
                        onClick={() => onOpenEvent(e.id)}
                        className="group flex min-h-12 w-full items-center gap-3 border-l-2 py-2.5 pl-3 pr-3 text-left transition-colors hover:bg-row-hover motion-reduce:transition-none"
                        style={{ borderLeftColor: isFest ? 'var(--la-second)' : 'var(--la-accent-fill)' }}
                      >
                        <span className="w-6 shrink-0 font-mono text-[11px] font-bold tabular-nums text-text-faint">
                          {String(i + 1).padStart(2, '0')}
                        </span>
                        <span
                          className="shrink-0"
                          style={{ color: group ? FORMAT_GROUP_COLOR[group] : isFest ? 'var(--la-second)' : 'var(--la-text-faint)' }}
                        >
                          <FormatPictograph group={group ?? 'unset'} size={15} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="truncate font-display text-[15px] font-semibold text-text group-hover:text-accent">
                              <EventTitle event={e} />
                            </span>
                            {isFav && (
                              <span
                                title="Favourite set"
                                className="inline-flex items-center gap-0.5 rounded-control bg-second px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wider text-on-second"
                              >
                                <Heart className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                                Fav
                              </span>
                            )}
                            {isHeadliner && (
                              <span className="rounded-control bg-accent-tint px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-wider text-accent">
                                Headliner
                              </span>
                            )}
                            {alias && (
                              <span className="rounded-control bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
                                as {alias}
                              </span>
                            )}
                            {b2bPartners.length > 0 && (
                              <span className="rounded-control bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
                                b2b {b2bPartners.join(', ')}
                              </span>
                            )}
                            {setTypeOf(setKind) && <SetPill set={setKind} />}
                          </div>
                          {place && <p className="mt-0.5 truncate text-xs text-text-muted">{place}</p>}
                        </div>
                        <span className="shrink-0 whitespace-nowrap font-mono text-xs tabular-nums text-text-muted">
                          {whenLabel(e) ?? 'Date unknown'}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
