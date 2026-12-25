import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { LoggedEvent } from '../services/lineupApi';
import type { ArtistSummary } from '../services/artists';
import { eventYear, placeLabel, whenLabel } from '../services/format';
import { resolveArtistPortraits, type MemberPortraitsResponse } from '../services/portraits';
import { EventTitle } from './EventTitle';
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
// then every show you went to with this act, oldest first. Full screen on a phone, a wide sheet above that.
// All counts come from the member's own events (ArtistSummary); nothing is fetched beyond portraits.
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
  const dated = a.events.filter((e) => eventYear(e) !== null);
  const undated = a.events.filter((e) => eventYear(e) === null);
  const first = dated[dated.length - 1];
  const latest = dated[0];
  const shows = [...dated].reverse().concat(undated);
  const times = a.events.length;
  const cities = a.cities.length;
  // Your set mark for this act at each show (docs/specs/special-set-types.md). Blank is a normal set.
  const setAt = (e: LoggedEvent) => e.seen.find((s) => s.key === a.key && s.set)?.set;
  const special = a.events.filter((e) => setTypeOf(setAt(e))).length;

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
          <PhotoBanner src={urlLg} minHeight={360}>
            <h2 className="poster-head m-0 break-words text-[clamp(52px,11vw,128px)] leading-[0.95]">{a.name}</h2>
            <p className="mt-1 text-sm opacity-80">
              {times === 0 && a.guestAt.length > 0 ? 'Surprise guest appearances only' : cities > 0 ? `Seen in ${cities} ${cities === 1 ? 'city' : 'cities'}` : `Seen ${times} ${times === 1 ? 'time' : 'times'}`}
            </p>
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
              {special > 0 && <div className="mt-1 text-xs">{special} special {special === 1 ? 'set' : 'sets'}</div>}
              {a.guestAt.length > 0 && (
                <div className="mt-1 text-xs">
                  {a.guestAt.length} guest {a.guestAt.length === 1 ? 'appearance' : 'appearances'}
                </div>
              )}
            </PostIt>
            <ShowNote label="First show" event={first} tilt={1} tone="second" />
            <ShowNote label="Latest show" event={latest} tilt={-0.75} tone="accent" />
          </div>

          {extras}

          {a.guestAt.length > 0 && (
            <section aria-label={`${a.name} as a surprise guest`} className="space-y-2">
              <h3 className="font-mono text-xs uppercase tracking-wide text-text-muted">Surprise guest appearances</h3>
              <ul className="divide-y divide-line">
                {a.guestAt.map(({ event: e, host }) => (
                  <li key={`${e.id}:${host}`}>
                    <button
                      type="button"
                      onClick={() => onOpenEvent(e.id)}
                      className="flex w-full items-baseline gap-3 py-2.5 text-left row-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      <span className="min-w-0 flex-1 truncate text-sm text-text"><EventTitle event={e} /></span>
                      <span className="shrink-0 text-xs text-text-muted">during {host}'s set</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-label={`Shows with ${a.name}`}>
            <ul className="divide-y divide-line">
              {shows.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => onOpenEvent(e.id)}
                    className="group flex min-h-11 w-full flex-col gap-0.5 rounded-control px-2 py-2 text-left text-sm row-hover sm:min-h-9 sm:flex-row sm:items-baseline sm:gap-4"
                  >
                    <span className="shrink-0 whitespace-nowrap font-mono text-xs tabular-nums text-text-muted sm:w-40">{whenLabel(e) ?? 'Date unknown'}</span>
                    <span className="min-w-0 truncate text-text group-hover:text-accent">
                      <EventTitle event={e} />
                      {e.venue && <span className="text-text-muted"> · {e.venue}</span>}
                    </span>
                    {setTypeOf(setAt(e)) && <SetPill set={setAt(e)} />}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
