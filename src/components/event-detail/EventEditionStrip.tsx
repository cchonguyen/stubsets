import React from 'react';
import { RotateCcw, Search } from 'lucide-react';
import { Edition, EventPatch, LoggedEvent, eventsApi } from '../../services/lineupApi';
import type { BundleApplyPayload } from '../../server/events/types';
import { weekendLabel } from '../../services/format';
import { needsWeekendPrompt } from '../../services/poster';
import { EditionCheckStrip } from '../CheckDetails';
import { IconButton } from '../ui/IconButton';
import { useToast } from '../ui/Toast';
import { cardTitle, SectionHelp } from './shared';

export interface EventEditionStripProps {
  event: LoggedEvent;
  edition: Edition | null;
  busy: string | null;
  checkError: string | null;
  justChecked: boolean;
  canDeepSearch: boolean;
  weekendPromptDismissed: boolean;
  onDismissWeekendPrompt: () => void;
  onOpenDateRow: () => void;
  onSave: (patch: EventPatch) => void;
  onTopCheckDetails: () => void;
  onRun: (label: string, fn: () => Promise<LoggedEvent | void>) => Promise<LoggedEvent | void>;
  onJumpToSources: () => void;
  onPick?: (candidateId: string, bundle?: BundleApplyPayload) => void;
}

export const EventEditionStrip: React.FC<EventEditionStripProps> = ({
  event,
  edition,
  busy,
  checkError,
  justChecked,
  canDeepSearch,
  weekendPromptDismissed,
  onDismissWeekendPrompt,
  onOpenDateRow,
  onSave,
  onTopCheckDetails,
  onRun,
  onJumpToSources,
  onPick,
}) => {
  const toast = useToast();
  const details = event.details;

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-0.5">
          <h3 className={cardTitle}>The edition</h3>
          <SectionHelp label="The edition">
            Tap a row to change it. The magnifying glass, or Check details at the bottom, looks for this date and place in other sources.
          </SectionHelp>
        </div>
        {/* Runs the same plain Check details as the button in "Where every detail came from", whose card shows
            what it finds. It never starts Deep search. */}
        <IconButton
          icon={Search}
          label={busy === 'research' ? 'Checking details…' : 'Check details'}
          busy={busy === 'research'}
          disabled={busy === 'research' || busy === 'research-gemini'}
          onClick={onTopCheckDetails}
          className="disabled:cursor-default disabled:opacity-60"
        />
      </div>

      <EditionCheckStrip
        busy={busy === 'research'}
        pickBusy={busy === 'pick'}
        status={details.status}
        candidates={details.candidates}
        error={checkError}
        justChecked={justChecked}
        canDeepSearch={canDeepSearch}
        eventFormat={event.format ?? null}
        existingSeenKeys={(event.seen ?? []).map((s) => s.key)}
        onPick={
          onPick ??
          ((id, bundle) => void onRun('pick', () => eventsApi.pick(event.id, id, undefined, undefined, bundle)))
        }
        onJumpToSources={onJumpToSources}
      />

      {needsWeekendPrompt(event, edition) && !weekendPromptDismissed && edition?.weekends && (
        <div className="space-y-2 rounded-card border border-accent-tint-line bg-accent-tint p-2.5">
          <p className="text-sm font-medium text-text">Which weekend did you go?</p>
          <div className="flex flex-wrap items-center gap-2">
            {edition.weekends.map((w) => (
              <button
                key={w.weekend}
                type="button"
                onClick={() => onSave({ weekend: w.weekend })}
                className="min-h-11 rounded-control border border-accent-tint-line bg-accent-tint px-3 text-sm text-text hover:bg-accent-tint sm:min-h-9"
              >
                {weekendLabel(w)}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                onDismissWeekendPrompt();
                onOpenDateRow();
              }}
              className="min-h-11 px-2 text-xs text-text-muted hover:text-text hover:underline sm:min-h-9"
            >
              Other dates
            </button>
          </div>
        </div>
      )}

      {event.editionId && event.overrides && Object.keys(event.overrides).length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-surface-2 px-3 py-2">
          <p className="text-xs text-text-muted">
            {Object.keys(event.overrides).length === 1
              ? '1 field overridden by you.'
              : `${Object.keys(event.overrides).length} fields overridden by you.`}
          </p>
          <button
            type="button"
            disabled={busy === 'reset-canon'}
            onClick={() =>
              void onRun('reset-canon', () => eventsApi.resetCanon(event.id)).then(() =>
                toast({ message: 'Reset to canonical details.' }),
              )
            }
            className="inline-flex min-h-9 items-center gap-1.5 rounded-control border border-line-strong bg-surface-1 px-2.5 text-xs font-medium text-text hover:text-accent disabled:cursor-default disabled:opacity-60"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            {busy === 'reset-canon' ? 'Resetting…' : 'Reset to canon'}
          </button>
        </div>
      )}
    </>
  );
};
