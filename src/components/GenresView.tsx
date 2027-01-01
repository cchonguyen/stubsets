import React, { useEffect, useMemo, useState } from 'react';
import { BarChart2, BookOpen, Orbit } from 'lucide-react';
import { levelOf } from '../server/events/genreVocabulary';
import { genresApi, type GenresList, type LoggedEvent } from '../services/lineupApi';
import { genresByArtist } from '../services/genres';
import {
  genreTabFromParam,
  rememberedGenreTab,
  rememberGenreTab,
  type GenreTab,
  type NavStorage,
} from '../services/nav';
import { GenresRanking } from './GenresRanking';
import { GenreStory } from './GenreStory';
import { GenreConstellation } from './GenreConstellation';
import { Tabs, type TabItem } from './ui/Tabs';

type GenreData = Pick<GenresList, 'genres' | 'vocabulary' | 'map'>;
const NO_GENRES: GenreData = { genres: [], vocabulary: { genres: [] }, map: [] };

const navStorage = (): NavStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const GENRE_TAB_ITEMS: Array<TabItem<GenreTab>> = [
  { value: 'breakdown', label: 'Breakdown', icon: BarChart2 },
  { value: 'story', label: 'Story & Timeline', icon: BookOpen },
  { value: 'constellation', label: 'Constellation', icon: Orbit },
];

interface GenresViewProps {
  events: LoggedEvent[];
  onOpenEvent: (id: string) => void;
  onOpenArtistsWithGenre: (filterValue: string) => void;
}

export const GenresView: React.FC<GenresViewProps> = ({
  events,
  onOpenEvent,
  onOpenArtistsWithGenre,
}) => {
  const [activeTab, setActiveTabState] = useState<GenreTab>(() => {
    const param = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('tab') : null;
    return genreTabFromParam(param) ?? rememberedGenreTab(navStorage());
  });

  const setActiveTab = (next: GenreTab) => {
    setActiveTabState(next);
    rememberGenreTab(next, navStorage());
    if (typeof window === 'undefined') return;
    const url =
      next === 'breakdown'
        ? `${window.location.pathname}?view=genres`
        : `${window.location.pathname}?view=genres&tab=${next}`;
    window.history.replaceState(null, '', url);
  };

  useEffect(() => {
    const onPop = () => {
      const param = new URLSearchParams(window.location.search).get('tab');
      setActiveTabState(genreTabFromParam(param) ?? rememberedGenreTab(navStorage()));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const [genreData, setGenreData] = useState<GenreData>(NO_GENRES);
  useEffect(() => {
    genresApi
      .list()
      .then((r) => setGenreData({ genres: r.genres, vocabulary: r.vocabulary, map: r.map }))
      .catch(() => setGenreData(NO_GENRES));
  }, []);

  const today = new Date().toISOString().slice(0, 10);
  const byArtist = useMemo(
    () => genresByArtist(genreData.genres, genreData.vocabulary, genreData.map),
    [genreData],
  );
  const mapGroups = useMemo(() => {
    const families = (genreData.vocabulary?.genres ?? []).filter((g) => levelOf(g) === 'family').map((g) => g.name);
    return families.length ? families : [...new Set((genreData.map ?? []).map((m) => m.parent).filter(Boolean))];
  }, [genreData.map, genreData.vocabulary]);

  if (!events.length) {
    return (
      <p className="rounded-card border border-dashed border-line-strong p-6 text-center text-sm text-text-muted">
        Genre breakdowns appear once you have logged an event you went to.
      </p>
    );
  }

  return (
    <div className="space-y-5">
      <Tabs
        label="Genre views"
        variant="underline"
        wrap
        items={GENRE_TAB_ITEMS}
        value={activeTab}
        onChange={setActiveTab}
      />

      {activeTab === 'breakdown' && (
        <GenresRanking
          events={events}
          byArtist={byArtist}
          vocabulary={genreData.vocabulary}
          onOpenArtistsWithGenre={onOpenArtistsWithGenre}
        />
      )}

      {activeTab === 'story' && (
        <GenreStory
          events={events}
          byArtist={byArtist}
          vocabulary={genreData.vocabulary}
          mapGroups={mapGroups}
          today={today}
          onOpenEvent={onOpenEvent}
          onOpenConstellation={() => setActiveTab('constellation')}
        />
      )}

      {activeTab === 'constellation' && (
        <div className="rounded-card border border-line bg-surface-1 p-4 sm:p-5">
          <GenreConstellation
            events={events}
            byArtist={byArtist}
            vocabulary={genreData.vocabulary}
            onClose={() => setActiveTab('breakdown')}
          />
        </div>
      )}
    </div>
  );
};
