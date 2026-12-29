import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { StoryAct, StoryCard } from '../services/yearStory';
import { MONTH_NAMES } from '../server/lineup/months';

// "Play your year" (docs/specs/artist-photo-showcase.md §7): a full-screen story of the cards yearStory built,
// swiped sideways (scroll-snap) or stepped with Previous/Next, the arrow keys or the dots. 9:16 on a phone,
// centred at the same shape on a wider screen. Always dark, so text uses a fixed light ink.

const INK = '#f4f4f6';
const WASH =
  'linear-gradient(170deg, color-mix(in oklab, var(--accent-500) 30%, #08080a) 0%, color-mix(in oklab, var(--accent-500) 12%, #0a0a0d) 55%, #0b0b0e 100%)';
const FADE_DOWN = 'linear-gradient(180deg, #000 55%, transparent 100%)';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const day = (iso?: string) => {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return d ? `${d} ${MONTH_NAMES[m - 1]} ${y}` : '';
};

// A photo filling its box, faces weighted to the top, fading out at the bottom; the letter tile without one.
function Photo({ act, className = '', fade = true }: { act: StoryAct; className?: string; fade?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (act.photo && !failed)
    return (
      <img
        src={act.photo}
        alt=""
        onError={() => setFailed(true)}
        className={`h-full w-full object-cover ${className}`}
        style={{ objectPosition: '50% 22%', ...(fade ? { maskImage: FADE_DOWN, WebkitMaskImage: FADE_DOWN } : {}) }}
      />
    );
  return (
    <div aria-hidden="true" className={`flex h-full w-full items-center justify-center ${className}`} style={{ background: `hsl(${act.hue} 45% 32%)` }}>
      <span className="poster-head text-7xl leading-none text-white/95">{act.initials}</span>
    </div>
  );
}

const Kicker = ({ children }: { children: React.ReactNode }) => (
  <p className="font-mono text-xs font-semibold uppercase tracking-[0.18em] opacity-75">{children}</p>
);
const Big = ({ children }: { children: React.ReactNode }) => <p className="poster-head text-5xl leading-[0.95] sm:text-6xl">{children}</p>;
const Pink = ({ children }: { children: React.ReactNode }) => <span className="text-[color:var(--la-second)]">{children}</span>;

function Card({ card, onOpenPoster }: { card: StoryCard; onOpenPoster?: () => void }) {
  switch (card.kind) {
    case 'totals':
      return (
        <div className="flex h-full flex-col justify-center gap-6 p-8">
          <Kicker>Your {card.year}</Kicker>
          <div className="space-y-2">
            <Big><Pink>{card.shows}</Pink> {card.shows === 1 ? 'show' : 'shows'}</Big>
            <Big><Pink>{card.acts}</Pink> {card.acts === 1 ? 'act' : 'acts'}</Big>
            {card.venues > 0 && <Big><Pink>{card.venues}</Pink> {card.venues === 1 ? 'venue' : 'venues'}</Big>}
            {card.cities > 0 && <Big><Pink>{card.cities}</Pink> {card.cities === 1 ? 'city' : 'cities'}</Big>}
          </div>
        </div>
      );
    case 'mostSeen':
      return (
        <div className="flex h-full flex-col">
          <div className={`grid min-h-0 flex-[3] gap-1 ${card.acts.length === 1 ? 'grid-rows-1' : card.acts.length === 2 ? 'grid-rows-2' : 'grid-rows-3'}`}>
            {card.acts.map((a, i) => (
              <div key={a.key} className="min-h-0 overflow-hidden">
                <Photo act={a} fade={i === card.acts.length - 1} />
              </div>
            ))}
          </div>
          <div className="space-y-2 px-8 pb-20 pt-4">
            <Kicker>Most seen in {card.year}</Kicker>
            <Big>{card.acts.map((a) => a.name).join(', ')}</Big>
            <p className="text-lg"><Pink>{plural(card.count, 'time')}</Pink>{card.acts.length > 1 ? ' each' : ''}</p>
          </div>
        </div>
      );
    case 'closing':
      return (
        <div className="flex h-full flex-col">
          <div className="min-h-0 flex-[3] overflow-hidden"><Photo act={card.act} /></div>
          <div className="space-y-2 px-8 pb-20 pt-4">
            <Kicker>Closing the year</Kicker>
            <Big>{card.act.name}</Big>
            <p className="text-lg opacity-85">{card.event.name !== card.act.name ? `${card.event.name} · ` : ''}{day(card.event.date)}</p>
          </div>
        </div>
      );
    case 'newFaces':
      return card.act ? (
        <div className="flex h-full flex-col">
          <div className="min-h-0 flex-[3] overflow-hidden"><Photo act={card.act} /></div>
          <div className="space-y-2 px-8 pb-20 pt-4">
            <Kicker>New faces</Kicker>
            <Big><Pink>{card.count}</Pink> {card.count === 1 ? 'first-timer' : 'first-timers'}</Big>
            <p className="text-lg opacity-85">Including {card.act.name}, {plural(card.actCount ?? 0, 'time')} already.</p>
          </div>
        </div>
      ) : (
        <div className="flex h-full flex-col justify-center gap-6 p-8">
          <Kicker>New faces</Kicker>
          <Big><Pink>{card.count}</Pink> {card.count === 1 ? 'first-timer' : 'first-timers'}</Big>
          <p className="text-lg opacity-85">Acts you saw for the first time in {card.year}.</p>
        </div>
      );
    case 'longRun':
      return (
        <div className="flex h-full flex-col">
          <div className="min-h-0 flex-[3] overflow-hidden"><Photo act={card.act} /></div>
          <div className="space-y-2 px-8 pb-20 pt-4">
            <Kicker>The long run</Kicker>
            <Big>{card.act.name}</Big>
            <p className="text-lg"><Pink>{plural(card.allTime, 'time')}</Pink> all-time, and again in {card.year}.</p>
          </div>
        </div>
      );
    case 'poster':
      return (
        <div className="flex h-full flex-col items-center justify-center gap-6 px-8 pb-20 pt-14 text-center">
          <Kicker>Your {card.year} poster</Kicker>
          <div className="w-full max-w-[260px] rounded-md border border-white/25 bg-[#121218] p-5 shadow-2xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-white/60">
              STUBSETS · {card.year}
            </p>
            <p className="poster-head mt-1 text-5xl leading-none text-[color:var(--la-second)]">{card.year}</p>
            {card.topActs.length > 0 && (
              <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-white/90">
                {card.topActs.join(' · ')}
              </p>
            )}
            <p className="mt-4 border-t border-white/15 pt-2 font-mono text-[10px] uppercase tracking-wider text-white/65">
              {plural(card.shows, 'show')} · {plural(card.acts, 'act')}
            </p>
          </div>
          {onOpenPoster && (
            <button
              type="button"
              onClick={onOpenPoster}
              className="inline-flex min-h-11 items-center rounded-control bg-accent-fill px-5 py-2.5 text-sm font-semibold text-on-accent hover:brightness-110"
            >
              Customize &amp; download poster
            </button>
          )}
        </div>
      );
  }
}

const cardLabel = (c: StoryCard): string => {
  switch (c.kind) {
    case 'totals': return `Your ${c.year}: ${plural(c.shows, 'show')}, ${plural(c.acts, 'act')}, ${plural(c.venues, 'venue')}, ${plural(c.cities, 'city', 'cities')}.`;
    case 'mostSeen': return `Most seen in ${c.year}: ${c.acts.map((a) => a.name).join(', ')}, ${plural(c.count, 'time')}.`;
    case 'closing': return `Closing the year: ${c.act.name}, ${day(c.event.date)}.`;
    case 'newFaces': return `${plural(c.count, 'first-timer')}${c.act ? `, including ${c.act.name}` : ''}.`;
    case 'longRun': return `The long run: ${c.act.name}, ${plural(c.allTime, 'time')} all-time.`;
    case 'poster': return `Your ${c.year} Gig Poster: ${plural(c.shows, 'show')}, ${plural(c.acts, 'act')}.`;
  }
};

export function YearStory({
  year,
  cards,
  onClose,
  onOpenPoster,
}: {
  year: number;
  cards: StoryCard[];
  onClose: () => void;
  onOpenPoster?: () => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);

  const go = useCallback(
    (i: number) => {
      const el = track.current;
      if (!el) return;
      const next = Math.max(0, Math.min(cards.length - 1, i));
      el.scrollTo({ left: next * el.clientWidth, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    },
    [cards.length],
  );

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') go(at + 1);
      else if (e.key === 'ArrowLeft') go(at - 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [at, go, onClose]);

  const onScroll = () => {
    const el = track.current;
    if (el && el.clientWidth) setAt(Math.round(el.scrollLeft / el.clientWidth));
  };

  const nav = 'flex h-11 w-11 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur hover:bg-black/65 disabled:opacity-30';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={`Your ${year}`}
        tabIndex={-1}
        className="relative h-full w-full overflow-hidden outline-none sm:h-[min(92vh,900px)] sm:w-auto sm:aspect-[9/16]"
        style={{ background: WASH, color: INK }}
      >
        <div
          ref={track}
          onScroll={onScroll}
          className="flex h-full snap-x snap-mandatory overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {cards.map((c, i) => (
            <section key={c.kind} aria-roledescription="slide" aria-label={`${i + 1} of ${cards.length}: ${cardLabel(c)}`} className="h-full w-full shrink-0 snap-start">
              <Card card={c} onOpenPoster={onOpenPoster} />
            </section>
          ))}
        </div>

        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-1.5 p-3">
          <div className="flex flex-1 gap-1.5" role="tablist" aria-label="Cards">
            {cards.map((c, i) => (
              <button
                key={c.kind}
                type="button"
                role="tab"
                aria-selected={i === at}
                aria-label={`Card ${i + 1}`}
                onClick={() => go(i)}
                className="pointer-events-auto h-6 flex-1 py-2.5"
              >
                <span className={`block h-1 w-full rounded-full ${i <= at ? 'bg-white' : 'bg-white/35'}`} />
              </button>
            ))}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={`pointer-events-auto ${nav}`}>
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-between p-3">
          <button type="button" onClick={() => go(at - 1)} disabled={at === 0} aria-label="Previous" className={`pointer-events-auto ${nav}`}>
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button type="button" onClick={() => go(at + 1)} disabled={at >= cards.length - 1} aria-label="Next" className={`pointer-events-auto ${nav}`}>
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
