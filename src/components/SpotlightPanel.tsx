import React, { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { startIndex, type ComingUpEventLine, type SpotlightCard } from '../services/spotlight';
import type { MemberPortraitsResponse } from '../services/portraits';
import { ArtistAvatar } from './ui/ArtistAvatar';

interface SpotlightPanelProps {
  cards: SpotlightCard[];
  onOpenEvent?: (id: string) => void;
  portraits?: Partial<MemberPortraitsResponse> | null;
}

function cardTitle(card: SpotlightCard): string {
  if (card.kind === 'comingUp') return 'Coming up';
  if (card.kind === 'onThisDay') return 'On this day';
  if (card.kind === 'mostSeen') return `Most seen in ${card.data.year}`;
  if (card.kind === 'tourFollower') return 'On tour';
  if (card.kind === 'nextMilestone') return 'Next milestone';
  return card.data.kind === 'streak' ? 'Streak' : 'Since your last show';
}

function milestoneUnit(kind: 'shows' | 'artists' | 'venues', n: number): string {
  if (kind === 'shows') return n === 1 ? 'show' : 'shows';
  if (kind === 'artists') return n === 1 ? 'artist' : 'artists';
  return n === 1 ? 'venue' : 'venues';
}

function formatDay(d: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    return new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  }
  return d;
}

function formatMonthYear(d: string): string {
  if (/^\d{4}-\d{2}$/.test(d)) {
    return new Date(`${d}-01T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'long', year: 'numeric' });
  }
  return d;
}

function eventLines(item: ComingUpEventLine): { first: string; second: string; third: string | null } {
  const acts = item.acts.join(', ');
  const who = acts && item.venue ? `${acts} at ${item.venue}` : acts || item.venue || '';
  const second = [who, item.date ? formatDay(item.date) : ''].filter(Boolean).join(' · ');
  const genres = item.genres.join(', ') + (item.moreGenres > 0 ? ` +${item.moreGenres}` : '');
  return {
    first: item.eventName,
    second,
    third: genres || null,
  };
}

const navButton =
  'inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-text-muted hover:text-text disabled:opacity-40';

export const SpotlightPanel: React.FC<SpotlightPanelProps> = ({ cards, onOpenEvent, portraits }) => {
  const [picked, setPicked] = useState(() => startIndex(cards.length));

  if (cards.length === 0) return null;

  const index = Math.min(picked, cards.length - 1);
  const card = cards[index];
  const showControls = cards.length > 1;
  const gap = card.kind === 'streakOrGap' && card.data.kind === 'gap' ? card.data : null;

  const go = (next: number) => setPicked(((next % cards.length) + cards.length) % cards.length);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-text-muted">
          {cardTitle(card)}
        </h3>
        {showControls && (
          <div className="flex items-center gap-1">
            <button type="button" aria-label="Previous stat" onClick={() => go(index - 1)} className={navButton}>
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <span aria-hidden="true" className="flex items-center gap-1 px-1">
              {cards.map((c, i) => (
                <span
                  key={`${c.kind}-${i}`}
                  className={`h-1.5 w-1.5 rounded-full ${i === index ? 'bg-accent' : 'bg-line'}`}
                />
              ))}
            </span>
            <button type="button" aria-label="Next stat" onClick={() => go(index + 1)} className={navButton}>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {card.kind === 'comingUp' && (
        <>
          <ul className="space-y-2">
            {card.items.map((item) => {
              const lines = eventLines(item);
              const body = (
                <>
                  <span className="block font-medium text-text">{lines.first}</span>
                  <span className="block text-xs text-text-muted">{lines.second}</span>
                  {lines.third && <span className="block text-[11px] text-text-faint">{lines.third}</span>}
                </>
              );
              return (
                <li key={item.eventId} className="text-sm">
                  {onOpenEvent ? (
                    <button
                      type="button"
                      onClick={() => onOpenEvent(item.eventId)}
                      className="inline-flex min-h-11 w-full flex-col items-start text-left hover:text-accent sm:min-h-9"
                    >
                      {body}
                    </button>
                  ) : (
                    <p>{body}</p>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-[11px] text-text-faint">
            From events you planned. They never count in your totals until you went.
          </p>
        </>
      )}

      {card.kind === 'onThisDay' && (
        <ul className="space-y-2">
          {card.items.map((item) => {
            const body = (
              <>
                <span className="block font-medium text-text">{item.eventName}</span>
                <span className="block text-xs text-text-muted">
                  {item.yearsAgo === 1 ? '1 year ago' : `${item.yearsAgo} years ago`}
                  {item.venue ? ` · at ${item.venue}` : ''}
                </span>
                {item.acts.length > 0 && (
                  <span className="block text-[11px] text-text-faint">{item.acts.join(', ')}</span>
                )}
              </>
            );
            return (
              <li key={item.eventId} className="text-sm">
                {onOpenEvent ? (
                  <button
                    type="button"
                    onClick={() => onOpenEvent(item.eventId)}
                    className="inline-flex min-h-11 w-full flex-col items-start text-left hover:text-accent sm:min-h-9"
                  >
                    {body}
                  </button>
                ) : (
                  <p>{body}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {card.kind === 'streakOrGap' && card.data.kind === 'streak' && (
        <div className="space-y-1">
          <p className="font-display text-lg text-text">{`${card.data.months} months in a row with a show`}</p>
          <p className="text-xs text-text-muted">Since {formatMonthYear(card.data.fromMonth)}.</p>
        </div>
      )}

      {card.kind === 'mostSeen' && (
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <ArtistAvatar
              name={card.data.top.name}
              artistKey={card.data.top.key}
              portraits={portraits}
              size={56}
            />
            <div className="min-w-0 space-y-0.5">
              <p className="truncate font-display text-lg text-text">{card.data.top.name}</p>
              <p className="text-xs text-text-muted">{`${card.data.top.count} shows this year`}</p>
            </div>
          </div>
          {card.data.runnerUp && (
            <p className="flex items-center gap-2 text-xs text-text-muted">
              <span>Runner-up:</span>
              <ArtistAvatar
                name={card.data.runnerUp.name}
                artistKey={card.data.runnerUp.key}
                portraits={portraits}
                size="sm"
              />
              <span>{`${card.data.runnerUp.name}, ${card.data.runnerUp.count} shows`}</span>
            </p>
          )}
        </div>
      )}

      {card.kind === 'tourFollower' && (
        <div className="space-y-1">
          <p className="font-display text-lg text-text">
            {`${card.data.stops} stops on ${card.data.series}`}
          </p>
          {card.data.cities.length > 0 && (
            <p className="text-xs text-text-muted">{card.data.cities.join(' · ')}</p>
          )}
        </div>
      )}

      {card.kind === 'nextMilestone' && (
        <div className="space-y-2">
          <div className="space-y-0.5">
            <p className="font-display text-lg text-text">
              {`${card.data.remaining} ${milestoneUnit(card.data.kind, card.data.remaining)} to ${card.data.target.toLocaleString()}`}
            </p>
            <p className="text-xs text-text-muted">
              {`${card.data.current.toLocaleString()} of ${card.data.target.toLocaleString()} ${card.data.kind} so far.`}
            </p>
          </div>
          <div className="h-1.5 w-full overflow-hidden bg-line" aria-hidden="true">
            <div
              className="h-full bg-accent"
              style={{ width: `${Math.min(100, Math.round((card.data.current / card.data.target) * 100))}%` }}
            />
          </div>
        </div>
      )}

      {gap && (
        <div className="space-y-1">
          <p className="font-display text-lg text-text">
            {gap.days === 0 ? 'Your last show was today' : `${gap.days} ${gap.days === 1 ? 'day' : 'days'} since your last show`}
          </p>
          {onOpenEvent ? (
            <button
              type="button"
              onClick={() => onOpenEvent(gap.lastEventId)}
              className="inline-flex min-h-11 items-center text-left text-xs text-text-muted hover:text-accent sm:min-h-9"
            >
              {`${gap.lastEventName}, ${formatDay(gap.lastDate)}`}
            </button>
          ) : (
            <p className="text-xs text-text-muted">{`${gap.lastEventName}, ${formatDay(gap.lastDate)}`}</p>
          )}
        </div>
      )}
    </div>
  );
};
