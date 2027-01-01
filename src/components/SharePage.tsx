import React, { useMemo } from 'react';
import { SharePanel } from './SharePanel';
import { ShareCards } from './ShareCards';
import { GigPosterStudio } from './gigPoster/GigPosterStudio';
import { cardEvents } from '../services/shareCard';
import { eventYear } from '../services/format';
import { useMemberPortraits } from '../services/portraits';
import type { LoggedEvent } from '../server/events/types';
import type { SharePageId } from '../services/nav';

// Share is a top-level section with 5 flat strip tabs: Gig Poster (default),
// Event Card, Year in Genres, Most Seen, and Public Link.
//
// In sample mode (`sample` set) nothing reaches the server: every action calls
// `sample` instead, which opens the sample explainer.

interface SharePageProps {
  page: SharePageId;
  events: LoggedEvent[];
  today: string;
  forcedPosterYear?: number | null;
  onOpenEvent?: (id: string) => void;
  sample?: () => void;
}

export const SharePage: React.FC<SharePageProps> = ({
  page,
  events,
  today,
  forcedPosterYear = null,
  onOpenEvent,
  sample,
}) => {
  const cards = useMemo(() => cardEvents(events, today), [events, today]);
  const portraits = useMemberPortraits(page === 'poster' ? cards.length : 0);
  const posterYears = useMemo(
    () => [...new Set(cards.map((e) => eventYear(e)).filter((y): y is number => Boolean(y)))].sort((a, b) => b - a),
    [cards],
  );

  if (page === 'poster') {
    if (!cards.length) {
      return (
        <p className="rounded-card border border-dashed border-line p-6 text-center text-sm text-text-muted">
          Gig posters appear once you have logged a show you went to.
        </p>
      );
    }
    return (
      <GigPosterStudio
        events={events}
        portraits={portraits}
        today={today}
        years={posterYears}
        defaultYear={posterYears[0] ?? null}
        forcedYear={forcedPosterYear}
        sample={sample}
        onOpenEvent={onOpenEvent}
      />
    );
  }

  if (page === 'public-link') {
    return <SharePanel sample={sample} events={events} today={today} />;
  }

  const cardKind = page === 'year-genres' ? 'yearGenres' : page === 'most-seen' ? 'mostSeen' : 'event';
  return <ShareCards cardKind={cardKind} events={events} today={today} sample={sample} />;
};
