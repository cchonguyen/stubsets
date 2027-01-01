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
  'inline-flex min-h-9 min-w-9 items-center justify-center rounded-control border border-line bg-surface-2 text-text-muted hover:border-line-strong hover:text-text disabled:opacity-40';

export const SpotlightPanel: React.FC<SpotlightPanelProps> = ({ cards, onOpenEvent, portraits }) => {
  const [picked, setPicked] = useState(() => startIndex(cards.length));

  if (cards.length === 0) return null;

  const index = Math.min(picked, cards.length - 1);
  const card = cards[index];
  const showControls = cards.length > 1;
  const gap = card.kind === 'streakOrGap' && card.data.kind === 'gap' ? card.data : null;

  const go = (next: number) => setPicked(((next % cards.length) + cards.length) % cards.length);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="poster-head text-xl leading-none text-text">{cardTitle(card)}</h3>
        {showControls && (
          <div className="flex items-center gap-1.5">
            <button type="button" aria-label="Previous stat" onClick={() => go(index - 1)} className={navButton}>
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <span aria-hidden="true" className="flex items-center gap-1 px-0.5">
              {cards.map((c, i) => (
                <span
                  key={`${c.kind}-${i}`}
                  className={`h-1.5 w-2 ${i === index ? 'bg-second' : 'bg-line-strong'}`}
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
                  <span className="block font-display text-[15px] font-semibold text-text">{lines.first}</span>
                  <span className="block text-xs text-text-muted">{lines.second}</span>
                  {lines.third && <span className="block font-mono text-[10.5px] text-text-faint">{lines.third}</span>}
                </>
              );
              return (
                <li key={item.eventId} className="text-sm">
                  {onOpenEvent ? (
                    <button
                      type="button"
                      onClick={() => onOpenEvent(item.eventId)}
                      className="flex min-h-11 w-full flex-col items-start rounded-card border border-line border-l-[3px] border-l-accent-fill bg-surface-2/60 px-3 py-2 text-left row-hover sm:min-h-9"
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="rounded-card border border-line border-l-[3px] border-l-accent-fill bg-surface-2/60 px-3 py-2">
                      {body}
                    </div>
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
                <span className="block font-display text-[15px] font-semibold text-text">{item.eventName}</span>
                <span className="block font-mono text-[11px] tabular-nums text-text-muted">
                  {item.yearsAgo === 1 ? '1 year ago' : `${item.yearsAgo} years ago`}
                  {item.venue ? ` · ${item.venue}` : ''}
                </span>
                {item.acts.length > 0 && (
                  <span className="block text-xs text-text-faint">{item.acts.join(', ')}</span>
                )}
              </>
            );
            return (
              <li key={item.eventId} className="text-sm">
                {onOpenEvent ? (
                  <button
                    type="button"
                    onClick={() => onOpenEvent(item.eventId)}
                    className="flex min-h-11 w-full flex-col items-start rounded-card border border-line border-l-[3px] border-l-second bg-surface-2/60 px-3 py-2 text-left row-hover sm:min-h-9"
                  >
                    {body}
                  </button>
                ) : (
                  <div className="rounded-card border border-line border-l-[3px] border-l-second bg-surface-2/60 px-3 py-2">
                    {body}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {card.kind === 'streakOrGap' && card.data.kind === 'streak' && (() => {
        const months = card.data.months;
        const pips = Math.min(12, months);
        return (
          <div className="space-y-2.5 rounded-card border border-line bg-surface-2/50 p-3">
            <div className="flex items-baseline gap-2.5">
              <span className="poster-head text-4xl leading-none tabular-nums text-second">{months}</span>
              <span className="font-display text-base font-semibold text-text">months in a row with a show</span>
            </div>
            <div className="flex items-center gap-1" aria-hidden="true">
              {Array.from({ length: pips }, (_, i) => (
                <span key={i} className={`h-2 flex-1 ${i === pips - 1 ? 'bg-second' : 'bg-accent-fill'}`} />
              ))}
              {months > 12 && (
                <span className="pl-1 font-mono text-[10px] font-bold text-second">+{months - 12}</span>
              )}
            </div>
            <p className="font-mono text-[11px] text-text-muted">Since {formatMonthYear(card.data.fromMonth)}.</p>
          </div>
        );
      })()}

      {card.kind === 'mostSeen' && (
        <div className="space-y-3 rounded-card border border-line bg-surface-2/50 p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <ArtistAvatar
                name={card.data.top.name}
                artistKey={card.data.top.key}
                portraits={portraits}
                size={56}
              />
              <div className="min-w-0 space-y-0.5">
                <p className="truncate font-display text-lg font-semibold text-text">{card.data.top.name}</p>
                <p className="font-mono text-[11px] uppercase tracking-wider text-text-muted">
                  Top act in {card.data.year}
                </p>
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="poster-head text-3xl leading-none tabular-nums text-second">{card.data.top.count}×</div>
              <div className="font-mono text-[9.5px] uppercase text-text-faint">shows</div>
            </div>
          </div>
          {card.data.runnerUp && (
            <div className="flex items-center gap-2 border-t border-dashed border-perf pt-2 text-xs text-text-muted">
              <span className="font-mono text-[10px] uppercase tracking-wider text-text-faint">Runner-up</span>
              <ArtistAvatar
                name={card.data.runnerUp.name}
                artistKey={card.data.runnerUp.key}
                portraits={portraits}
                size="xs"
              />
              <span className="truncate font-medium text-text">{card.data.runnerUp.name}</span>
              <span className="ml-auto font-mono text-[11px] tabular-nums text-text-muted">
                {card.data.runnerUp.count}×
              </span>
            </div>
          )}
        </div>
      )}

      {card.kind === 'tourFollower' && (
        <div className="space-y-2 rounded-card border border-line bg-surface-2/50 p-3">
          <div className="flex items-baseline gap-2">
            <span className="poster-head text-3xl leading-none tabular-nums text-accent">{card.data.stops}</span>
            <p className="font-display text-lg font-semibold leading-snug text-text">
              stops on {card.data.series}
            </p>
          </div>
          {card.data.cities.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {card.data.cities.map((c) => (
                <span key={c} className="rounded-control bg-surface-3 px-1.5 py-0.5 font-mono text-[10.5px] text-text-muted">
                  {c}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {card.kind === 'nextMilestone' && (() => {
        const pct = Math.min(100, Math.round((card.data.current / card.data.target) * 100));
        return (
          <div className="space-y-2.5 rounded-card border border-line bg-surface-2/50 p-3">
            <div className="flex items-baseline justify-between gap-2">
              <div className="space-y-0.5">
                <p className="font-display text-lg font-semibold leading-snug text-text">
                  {`${card.data.remaining} ${milestoneUnit(card.data.kind, card.data.remaining)} to ${card.data.target.toLocaleString()}`}
                </p>
                <p className="font-mono text-[11px] tabular-nums text-text-muted">
                  {`${card.data.current.toLocaleString()} of ${card.data.target.toLocaleString()} ${card.data.kind}`}
                </p>
              </div>
              <span className="poster-head text-2xl leading-none tabular-nums text-second">{pct}%</span>
            </div>
            <div className="h-2.5 w-full overflow-hidden bg-surface-3" aria-hidden="true">
              <div className="h-full bg-second" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })()}

      {gap && (
        <div className="space-y-1.5 rounded-card border border-line bg-surface-2/50 p-3">
          <div className="flex items-baseline gap-2.5">
            <span className="poster-head text-4xl leading-none tabular-nums text-text">{gap.days}</span>
            <span className="font-display text-base font-semibold text-text">
              {gap.days === 0 ? 'Your last show was today' : `${gap.days === 1 ? 'day' : 'days'} since your last show`}
            </span>
          </div>
          {onOpenEvent ? (
            <button
              type="button"
              onClick={() => onOpenEvent(gap.lastEventId)}
              className="inline-flex min-h-9 items-center text-left text-xs text-text-muted hover:text-accent"
            >
              {`${gap.lastEventName} · ${formatDay(gap.lastDate)}`}
            </button>
          ) : (
            <p className="text-xs text-text-muted">{`${gap.lastEventName} · ${formatDay(gap.lastDate)}`}</p>
          )}
        </div>
      )}
    </div>
  );
};
