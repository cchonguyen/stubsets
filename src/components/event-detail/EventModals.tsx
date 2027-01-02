import React from 'react';
import { ExternalLink, Loader2, Search } from 'lucide-react';
import { Edition, EventPatch, eventsApi, isActive, LoggedEvent, LookupJob } from '../../services/lineupApi';
import { editionUrl, isModifiedClick, rememberManageSearch } from '../../services/manageNav';
import { eventTitle } from '../../services/series';
import { reviewSubjectFromEdition } from '../../services/reviewRows';
import { LineupReview } from '../LineupReview';
import { Confirm } from '../ui/Confirm';
import { VersionPicker } from '../ui/VersionPicker';
import { PasteSetTimes } from '../PasteSetTimes';
import { useToast } from '../ui/Toast';
import type { MemberPortraitsResponse } from '../../services/portraits';
import type { EditionPerformance } from '../../server/lineup/types';

export interface EventModalsProps {
  event: LoggedEvent;
  edition: Edition | null;
  job: LookupJob | null;
  lineupActs: EditionPerformance[];
  portraits: Partial<MemberPortraitsResponse> | null;
  sets: Map<string, string>;
  lineupUrl: string;
  busy: string | null;
  isOwner: boolean;
  canManageEdition: boolean;
  confirmingMissed: boolean;
  setConfirmingMissed: (open: boolean) => void;
  confirmingDelete: boolean;
  setConfirmingDelete: (open: boolean) => void;
  reviewing: boolean;
  setReviewing: (open: boolean) => void;
  onSave: (patch: EventPatch) => Promise<boolean>;
  onRun: (label: string, fn: () => Promise<LoggedEvent | void>) => Promise<LoggedEvent | void>;
  onChange: (event: LoggedEvent) => void;
  onDeleted: () => void;
  onLoad: () => Promise<void>;
}

export const EventModals: React.FC<EventModalsProps> = ({
  event,
  edition,
  job,
  lineupActs,
  portraits,
  sets,
  lineupUrl,
  busy,
  isOwner,
  canManageEdition,
  confirmingMissed,
  setConfirmingMissed,
  confirmingDelete,
  setConfirmingDelete,
  reviewing,
  setReviewing,
  onSave,
  onRun,
  onChange,
  onDeleted,
  onLoad,
}) => {
  const toast = useToast();

  return (
    <>
      {confirmingMissed && (
        <Confirm
          title="Did you not go to this event?"
          message={`"${eventTitle(event)}" will be marked as one you didn't go to. It leaves your counts and history, and you can still find it in the Table.`}
          confirmLabel="I didn't go"
          onCancel={() => setConfirmingMissed(false)}
          onConfirm={() => {
            setConfirmingMissed(false);
            void onSave({ attendance: 'missed', daysAttended: [] });
          }}
        />
      )}
      {confirmingDelete && (
        <Confirm
          title="Delete event"
          message={`"${eventTitle(event)}" moves to Recently deleted in the Log, where you can restore it for 90 days.`}
          confirmLabel="Delete event"
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            void onRun('delete', async () => {
              await eventsApi.remove(event.id);
              toast({ message: `Deleted ${eventTitle(event)}` });
              onDeleted();
            });
          }}
        />
      )}
      {reviewing && (job || edition) && (
        <LineupReview
          job={job ?? reviewSubjectFromEdition(edition!)}
          event={event}
          edition={edition}
          portraits={portraits}
          sets={sets}
          canEdit={Boolean(job)}
          onSeenChange={(seen) => void onSave({ seen })}
          lineupTools={
            edition ? (
              <div className="space-y-2 rounded-control border border-line bg-surface-1 p-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                  <span className="font-medium text-text-muted">Lineup sources &amp; tools</span>
                  {!isActive(job?.status) && (
                    <button
                      type="button"
                      disabled={busy === 'lineup' || !(event.year || event.startDate)}
                      onClick={() => {
                        setReviewing(false);
                        void onRun('lineup', async () => (await eventsApi.findLineup(event.id, lineupUrl || undefined)).event);
                      }}
                      className="inline-flex min-h-9 items-center gap-1.5 text-text hover:text-accent disabled:opacity-50"
                    >
                      {busy === 'lineup' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                      Look up the lineup again
                    </button>
                  )}
                  {canManageEdition && event.editionId && (
                    <a
                      href={editionUrl(event.editionId)}
                      onClick={(e) => {
                        if (isModifiedClick(e)) return;
                        e.preventDefault();
                        setReviewing(false);
                        const url = editionUrl(event.editionId!);
                        window.history.pushState({ fromManageList: false }, '', url);
                        rememberManageSearch(new URL(url, window.location.origin).search);
                        window.dispatchEvent(new PopStateEvent('popstate'));
                      }}
                      className="inline-flex min-h-9 items-center gap-1 text-accent hover:underline"
                    >
                      View in Global Archive <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
                {(event.year || event.startDate) && (
                  <VersionPicker
                    load={async () => eventsApi.lineupVersions(event.id)}
                    confirmedActs={lineupActs.length}
                    busy={busy === 'lineup'}
                    onPick={(v, replace) => {
                      setReviewing(false);
                      void onRun('lineup', async () => (await eventsApi.findLineup(event.id, v.url, replace)).event);
                    }}
                  />
                )}
                {isOwner && event.startDate && !isActive(job?.status) && (
                  <PasteSetTimes
                    startDate={event.startDate}
                    endDate={event.endDate}
                    busy={busy === 'lineup'}
                    onSubmit={(url, text) => {
                      setReviewing(false);
                      void onRun('lineup', async () => (await eventsApi.pasteSetTimes(event.id, url, text)).event);
                    }}
                  />
                )}
              </div>
            ) : undefined
          }
          onClose={() => setReviewing(false)}
          onSaved={(updated) => {
            setReviewing(false);
            if (updated) onChange(updated);
            void onLoad();
          }}
        />
      )}
    </>
  );
};
