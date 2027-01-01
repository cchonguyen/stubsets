import React, { useEffect, useState } from 'react';
import type { YearReview } from '../services/stats';
import { barcodeBars } from '../services/ticket';
import { MONTH_NAMES } from '../server/lineup/months';
import { StubBarcode, StubSerial, Ticket, TicketKicker, TicketSmallLine } from './ui/Ticket';

interface YearTileProps {
  review: YearReview;
  cities: number;
  months: number[]; // shows per month, Jan to Dec (length 12)
  onOpen: () => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const MONTH_LETTERS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'] as const;

const WIDE = '(min-width: 640px)';

// Columns from 640px, rows on phones. Reads matchMedia so one ticket is rendered (no duplicate ids).
function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return wide;
}

// Twelve-month graphic rhythm strip scaled to the busiest month (peak pops in --la-second).
function SparkBars({ months }: { months: number[] }) {
  const max = Math.max(1, ...months);
  const peak = Math.max(0, ...months);
  return (
    <div aria-hidden="true" className="grid grid-cols-12 gap-1 pt-1">
      {months.map((n, i) => {
        const isPeak = peak > 0 && n === peak;
        const height = n > 0 ? Math.max(5, Math.round((n / max) * 34)) : 2;
        return (
          <div key={i} className="flex flex-col items-center gap-1" title={`${MONTH_NAMES[i]}: ${n}`}>
            <div className="flex h-9 w-full items-end">
              <span
                className={`block w-full ${isPeak ? 'bg-second' : n > 0 ? 'bg-accent-fill' : 'bg-perf'}`}
                style={{ height: `${height}px` }}
              />
            </div>
            <span
              className={`font-mono text-[9px] leading-none ${
                isPeak ? 'font-bold text-second' : n > 0 ? 'font-semibold text-text-muted' : 'text-text-faint'
              }`}
            >
              {MONTH_LETTERS[i]}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// "See your year" on Home: this year's shows, acts and cities, worked out from the same events as Stats.
// The share link is made in Stats (SharePanel), and it shares your whole history, not one year.
export const YearTile: React.FC<YearTileProps> = ({ review, cities, months, onOpen }) => {
  const wide = useWide();
  const line = [plural(review.events, 'show', 'shows'), plural(review.artists, 'act', 'acts'), plural(cities, 'city', 'cities')].join(' · ');

  const body = (
    <>
      <TicketKicker items={['Admit one', `Your ${review.year}`]} />
      <h2
        id="year-tile-title"
        className="font-display text-[28px] leading-none tracking-[-0.02em] text-text [text-wrap:balance] sm:text-[34px]"
      >
        {line}
      </h2>
      {review.topArtist && <TicketSmallLine>Most seen: {review.topArtist.label}</TicketSmallLine>}
      <SparkBars months={months} />
    </>
  );

  const stub = (
    <div className="flex h-full flex-col justify-between gap-3">
      <div className="space-y-0.5">
        <div aria-hidden="true" className="poster-head text-3xl leading-none text-text">
          {review.year}
        </div>
        <StubSerial text={`No. ${review.events}`} />
      </div>
      <StubBarcode bars={barcodeBars(`year-${review.year}`)} height={32} />
      <button
        type="button"
        onClick={onOpen}
        className="min-h-11 self-start font-mono text-xs font-bold uppercase tracking-wider text-accent hover:underline sm:min-h-9"
      >
        See your year ›
      </button>
    </div>
  );

  return (
    <Ticket
      layout={wide ? 'columns' : 'rows'}
      size="hero"
      stubWidth={154}
      label={`Your ${review.year} so far`}
      body={body}
      stub={stub}
    />
  );
};
