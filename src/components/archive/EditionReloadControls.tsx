import React from 'react';
import { canonicalApi } from '../../services/lineupApi';
import type { Edition } from '../../server/lineup/types';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { VersionPicker } from '../ui/VersionPicker';
import { PasteSetTimes } from '../PasteSetTimes';
import { field, openEditionLink } from './types';

export interface EditionReloadControlsProps {
  edition: Edition;
  hasLineup: boolean;
  reloadOpen: boolean;
  canLookupWithoutLink: boolean;
  lineupLink: string;
  onLineupLinkChange: (value: string) => void;
  findingLineup: boolean;
  onStartReload: () => void;
  onCancelReload: () => void;
  pasting: boolean;
  onPasteSets: (url: string, text: string) => void;
  lineupStatus: { text: string; lookupsLink?: boolean } | null;
  lookupsHref: string;
}

export const EditionReloadControls: React.FC<EditionReloadControlsProps> = ({
  edition,
  hasLineup,
  reloadOpen,
  canLookupWithoutLink,
  lineupLink,
  onLineupLinkChange,
  findingLineup,
  onStartReload,
  onCancelReload,
  pasting,
  onPasteSets,
  lineupStatus,
  lookupsHref,
}) => (
  <>
    {(!hasLineup || reloadOpen) && (
      <div className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
        <p className="text-xs text-text-muted">
          {hasLineup
            ? 'Paste a lineup or Clashfinder link (or pick a version below) to reload this edition. The lookup waits in Lookups so you can review added and removed acts before saving.'
            : canLookupWithoutLink
              ? 'Optional: paste a lineup or Clashfinder link to look up this edition.'
              : 'Paste a lineup or Clashfinder link to look up this edition.'}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            className={`${field} min-w-[14rem] flex-1`}
            value={lineupLink}
            onChange={(e) => onLineupLinkChange(e.target.value)}
            placeholder="https://clashfinder.com/m/... or lineup page link"
            aria-label="Lineup page"
          />
          {hasLineup && (
            <Button variant="primary" onClick={onStartReload} disabled={findingLineup}>
              {findingLineup && <Equalizer size="sm" />} Start reload
            </Button>
          )}
          {hasLineup && (
            <Button onClick={onCancelReload} disabled={findingLineup}>
              Cancel
            </Button>
          )}
        </div>
        {edition.name.trim() && Number.isInteger(edition.year) && (
          <VersionPicker
            key={`${edition.id}-${edition.year}`}
            load={async () => canonicalApi.versions(edition.name.trim(), edition.year)}
            onPick={(v) => onLineupLinkChange(v.url)}
          />
        )}
      </div>
    )}
    {edition.startDate && (
      <PasteSetTimes startDate={edition.startDate} endDate={edition.endDate} busy={pasting} onSubmit={onPasteSets} />
    )}
    {lineupStatus && (
      <p className="text-sm text-text-muted" role="status">
        {lineupStatus.text}{' '}
        {lineupStatus.lookupsLink && (
          <>
            Review the result under{' '}
            <a href={lookupsHref} onClick={(ev) => openEditionLink(ev, lookupsHref)} className="text-accent hover:underline">
              Lookups
            </a>
            .
          </>
        )}
      </p>
    )}
  </>
);
