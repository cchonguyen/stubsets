import React from 'react';
import type { CanonicalArtistSummary, LoggedEvent } from '../services/lineupApi';
import { SameArtistPanel } from './SameArtistPanel';
import { GenresPanel } from './GenresPanel';
import { pastArtistNames } from '../services/format';
import type { ToolbarAction } from './manage/ManageToolbar';
import type { SortKey } from '../services/manageList';
import {
  editionStatusWords,
  type ArchiveSection,
  type EditionStatus,
  type PortraitFilter,
} from './archive/types';
import { ArchiveBrands } from './archive/ArchiveBrands';
import { ArchiveSeries } from './archive/ArchiveSeries';
import { ArchiveEditions } from './archive/ArchiveEditionsList';
import { ArchiveArtists } from './archive/ArchiveArtists';
import { ArchiveLookups, ArchiveChanges } from './archive/ArchiveLookupsAndChanges';

// Global Archive (owner only). Each section is one body rendered by ManageView:
// Artists, Series, Brands, Genres, Editions & Lineups, Lookups, Changes. Counts only; no member names. Never writes a personal log.
// The search box and the edition status filter live in ManageView and arrive as props.

export type { ArchiveSection, EditionStatus, PortraitFilter };
export { editionStatusWords };

// Manage > Artists > Look-alikes: the same-artist review and the cleanup CSV.
const ArchiveLookalikes: React.FC = () => (
  <section className="space-y-4">
    <SameArtistPanel onChanged={() => undefined} />
  </section>
);

export const CanonicalArchive: React.FC<{
  section: ArchiveSection;
  query: string;
  status: EditionStatus;
  events: LoggedEvent[];
  initialPortraitFilter?: PortraitFilter;
  onEventsChanged?: () => void;
  onArtistsLoaded?: (artists: CanonicalArtistSummary[]) => void;
  sort?: SortKey;
  onActions?: (a: { primary?: ToolbarAction; more?: ToolbarAction[] }) => void;
}> = ({
  section,
  query,
  status,
  events,
  initialPortraitFilter,
  onEventsChanged,
  onArtistsLoaded,
  sort,
  onActions,
}) => {
  if (section === 'lookups') return <ArchiveLookups onEventsChanged={onEventsChanged} artistNames={pastArtistNames(events)} />;
  if (section === 'changes') return <ArchiveChanges />;
  if (section === 'series') return <ArchiveSeries query={query} sort={sort} onActions={onActions} />;
  if (section === 'brands') return <ArchiveBrands query={query} sort={sort} />;
  if (section === 'genres') return <GenresPanel query={query} events={events} sort={sort} onActions={onActions} />;
  if (section === 'editions') {
    return (
      <ArchiveEditions
        query={query}
        status={status}
        onEventsChanged={onEventsChanged}
        sort={sort}
        artistNames={pastArtistNames(events)}
      />
    );
  }
  if (section === 'photos') return <ArchiveArtists query={query} mode="photos" initialPortraitFilter={initialPortraitFilter} sort={sort} onArtistsLoaded={onArtistsLoaded} />;
  if (section === 'lookalikes') return <ArchiveLookalikes />;
  return <ArchiveArtists query={query} mode="all" initialPortraitFilter={initialPortraitFilter} sort={sort} onArtistsLoaded={onArtistsLoaded} />;
};
