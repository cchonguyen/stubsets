import { useState, type ReactNode } from 'react';
import { ChevronDown, RefreshCw, Wrench } from 'lucide-react';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { Popover } from '../ui/Popover';
import { ArtistCleanupPanel } from '../ArtistCleanupPanel';
import { SameArtistPanel } from '../SameArtistPanel';
import { FestivalsImport } from '../FestivalsImport';
import { TourImport } from '../TourImport';
import { SeriesCleanupPanel } from '../SeriesCleanupPanel';
import { ArtistBrandCleanupPanel } from '../ArtistBrandCleanupPanel';
import { TourNames } from '../TourNames';
import { EditionNameGaps } from '../EditionNameGaps';
import { ReaderRefreshPanel } from '../ReaderRefreshPanel';
import { VenueFillPanel } from '../VenueFillPanel';
import { VenueMergePanel } from '../VenueMergePanel';
import { FormatFillPanel } from '../FormatFillPanel';
import { HeadlinerFillPanel } from '../HeadlinerFillPanel';
import { ArtistGenresPanel } from '../ArtistGenresPanel';
import { backfillMissingPortraits, type LoggedEvent } from '../../services/lineupApi';
import { toolGroups, type ManageTabId, type ManageToolId } from '../../services/manageNav';
import type { ToolbarAction } from './ManageToolbar';

// The one Tools menu for every Manage tab, and the panel body each tool opens in the side panel.

const touch = 'min-h-11 sm:min-h-9';

function ActionLabel({ action }: { action: ToolbarAction }) {
  const Icon = action.icon;
  return (
    <>
      {Icon && <Icon className="h-4 w-4" aria-hidden="true" />}
      {action.label}
    </>
  );
}

interface ToolsMenuProps {
  tab: ManageTabId;
  owner: boolean;
  tabActions?: ToolbarAction[];
  onPick: (id: ManageToolId) => void;
}

export function ToolsMenu({ tab, owner, tabActions = [], onPick }: ToolsMenuProps) {
  const groups = toolGroups(tab, owner);
  if (groups.length === 0 && tabActions.length === 0) return null;
  const hasTabActions = tabActions.length > 0;
  return (
    <Popover
      label="Tools"
      align="end"
      closeOnPick
      content={
        <div className="max-h-[70vh] overflow-y-auto">
          {hasTabActions && (
            <div className="flex flex-col gap-1 pb-2">
              <p className="px-1 text-xs uppercase text-text-muted">This tab</p>
              {tabActions.map((action) => (
                <Button
                  key={action.label}
                  variant="ghost"
                  className={`${touch} w-full justify-start`}
                  onClick={action.onClick}
                  disabled={action.disabled}
                >
                  <ActionLabel action={action} />
                </Button>
              ))}
            </div>
          )}
          {groups.map((g) => (
            <div key={g.area} className="flex flex-col gap-1 pb-2">
              <p className="px-1 text-xs uppercase text-text-muted">
                {g.label}
                {g.here && !hasTabActions ? ' (this tab)' : ''}
              </p>
              {g.tools.map((t) => (
                <Button key={t.id} variant="ghost" className={`${touch} w-full justify-start`} onClick={() => onPick(t.id)}>
                  {t.label}
                </Button>
              ))}
            </div>
          ))}
        </div>
      }
    >
      <Button variant="secondary" className={touch}>
        <Wrench className="h-4 w-4" aria-hidden="true" />
        Tools
        <ChevronDown className="h-4 w-4" aria-hidden="true" />
      </Button>
    </Popover>
  );
}

// The portrait backfill: queues a photo lookup, then shows the same notice the photo box showed.
function PortraitBackfill() {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await backfillMissingPortraits();
      setNotice(
        res.queued
          ? `Portrait backfill queued for ${res.eligibleCount} eligible ${res.eligibleCount === 1 ? 'artist' : 'artists'}.`
          : `Portrait backfill is already active (${res.eligibleCount} eligible).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <p className="text-sm text-text-muted">Queues a photo lookup for artists with a MusicBrainz ID and no photo yet.</p>
      <Button variant="primary" onClick={() => void run()} disabled={busy}>
        {busy ? <Equalizer size="sm" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        Backfill missing photos
      </Button>
      {notice && (
        <p role="status" className="text-xs text-text-muted">
          {notice}
        </p>
      )}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
    </div>
  );
}

interface ToolPanelBodyProps {
  id: ManageToolId;
  events: LoggedEvent[];
  onClose: () => void;
  onDone: () => void;
}

export function ToolPanelBody({ id, events, onClose, onDone }: ToolPanelBodyProps): ReactNode {
  switch (id) {
    case 'artist-cleanup':
      return <ArtistCleanupPanel onApplied={onDone} />;
    case 'portrait-backfill':
      return <PortraitBackfill />;
    case 'same-artist':
      return <SameArtistPanel onChanged={onDone} />;
    case 'import-festivals':
      return <FestivalsImport onClose={onClose} onDone={onDone} />;
    case 'import-tour':
      return <TourImport kind="tour" seriesSlug={null} seriesName="" onClose={onClose} onDone={onDone} />;
    case 'series-cleanup':
      return <SeriesCleanupPanel />;
    case 'artist-brand-cleanup':
      return <ArtistBrandCleanupPanel onDone={onDone} />;
    case 'tour-names':
      return <TourNames onDone={onDone} />;
    case 'edition-name-gaps':
      return <EditionNameGaps />;
    case 'venue-fill':
      return <VenueFillPanel />;
    case 'venue-merge':
      return <VenueMergePanel />;
    case 'format-fill':
      return <FormatFillPanel events={events} onDone={onDone} />;
    case 'headliner-fill':
      return <HeadlinerFillPanel onDone={onDone} />;
    case 'artist-genres':
      return <ArtistGenresPanel events={events} onClose={onClose} />;
    case 'muse-refresh':
      return <ReaderRefreshPanel />;
    case 'genre-files':
      return null;
  }
}
