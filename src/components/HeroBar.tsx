import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { AttendanceState } from '../server/events/attendance';
import type { Gap } from '../services/table';
import { Button } from './ui/Button';
import { Pill } from './ui/Pill';
import { ThingsLeft } from './PosterHeader';

const STATUS: Record<AttendanceState, { text: string; tone: 'good' | 'warn' | 'neutral' }> = {
  went: { text: 'Counted', tone: 'good' },
  upcoming: { text: 'Upcoming', tone: 'neutral' },
  confirm: { text: 'Did you go?', tone: 'warn' },
  missed: { text: "Didn't go", tone: 'neutral' },
};

interface Props {
  state: AttendanceState;
  confirmedBy: number; // How many sources confirm the date.
  lineupCount: number; // Acts on the lineup that are not cancelled.
  onShowSources: () => void; // Scrolls to the sources of the event.
  onWent: () => void; // "Yes, I went": counts the show and tears the stub.
  onMissed: () => void; // "No, I didn't go".
  gaps: Gap[];
  current: Gap | null;
  needsWeekend?: boolean;
  onPick: (gap: Gap) => void;
  onNext: () => void;
  collapsed?: boolean;
  // Shown only on mobile (< md) so Fill Gaps, Next with gaps, and Rating live in the hero bar instead of crowding the top bar.
  mobileBar?: ReactNode;
}

// Collapsible bar under the ticket: status, dates confirmed, lineup count, "Did you go?", and what is still to fill in.
// On desktop (>= md), Fill Gaps and Rating live in the DetailShell top bar and this bar collapses by default.
// On mobile (< md), this bar stays visible with Fill Gaps and Rating so the top bar stays uncluttered.
export function HeroBar({
  state,
  confirmedBy,
  lineupCount,
  onShowSources,
  onWent,
  onMissed,
  gaps,
  current,
  needsWeekend,
  onPick,
  onNext,
  collapsed = false,
  mobileBar,
}: Props) {
  const status = STATUS[state];

  if (collapsed) {
    if (state !== 'confirm' && !mobileBar) return null;
    return (
      <section
        aria-label={state === 'confirm' ? 'Confirm attendance' : 'Fill gaps and rating'}
        className={`space-y-3 border-b border-line-strong px-4 py-3 sm:px-5 ${state === 'confirm' ? '' : 'md:hidden'}`}
      >
        {mobileBar && <div className="md:hidden">{mobileBar}</div>}
        {state === 'confirm' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Pill tone="warn">{status.text}</Pill>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" className="min-h-11 sm:min-h-9" onClick={onWent}>
                  Yes, I went
                </Button>
                <Button className="min-h-11 sm:min-h-9" onClick={onMissed}>
                  No, I didn't go
                </Button>
              </div>
            </div>
            <p className="text-xs text-text-muted">It's over, and it stays out of Stats, Artists and the Map until you say.</p>
          </div>
        )}
      </section>
    );
  }

  return (
    <section aria-label="Status and gaps" className="space-y-3 border-b border-line-strong px-4 py-3.5 sm:px-5 sm:py-4">
      {mobileBar && <div className="md:hidden">{mobileBar}</div>}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={status.tone}>
            {status.tone === 'good' && <Check className="h-3 w-3" aria-hidden="true" />}
            {status.text}
          </Pill>
          {confirmedBy > 0 && (
            <button
              type="button"
              onClick={onShowSources}
              className="inline-flex min-h-11 items-center rounded-full sm:min-h-9"
            >
              <Pill tone="good">
                Date confirmed by {confirmedBy} {confirmedBy === 1 ? 'source' : 'sources'}
              </Pill>
            </button>
          )}
          {lineupCount > 0 && <Pill tone="accent">Lineup · {lineupCount} acts, all cited</Pill>}
        </div>
        {state === 'confirm' && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" className="min-h-11 sm:min-h-9" onClick={onWent}>
              Yes, I went
            </Button>
            <Button className="min-h-11 sm:min-h-9" onClick={onMissed}>
              No, I didn't go
            </Button>
          </div>
        )}
      </div>
      {state === 'confirm' && <p className="text-xs text-text-muted">It's over, and it stays out of Stats, Artists and the Map until you say.</p>}
      {state === 'upcoming' && <p className="text-xs text-text-muted">Upcoming. Not counted until you say you went.</p>}
      <ThingsLeft gaps={gaps} current={current} needsWeekend={needsWeekend} onPick={onPick} onNext={onNext} />
    </section>
  );
}
