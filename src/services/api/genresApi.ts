import type { GenreVocabCsvPreview, GenreVocabCsvRow } from '../../server/events/genreVocabCsv';
import type { GenreRelationsCsvPreview, GenreRelationsCsvRow } from '../../server/events/genreRelationsCsv';
import type { LineupLinksPreview } from '../../server/events/genreRoutes';
import type { ArtistOrbit, ArtistOrbitChange } from '../../server/events/artistOrbits';
import type { OrbitsCsvPreview } from '../../server/events/artistOrbitsCsv';
import type {
  ArtistGenres,
  GenreCollision,
  GenreMapEntry,
  GenreRelationType,
  GenreVocabChange,
  GenreVocabulary,
  KnownGenre,
} from '../../server/events/genreTypes';
import type { GenreMergePlan } from '../../server/events/genreVocabularyManage';
import { outgoing, post, request } from './http';

// Artist orbits (docs/specs/genre-taxonomy-release-3.md section 4). The owner's CSV: the file replaces the whole set.
export const orbitsApi = {
  // The orbits a member may see (the owner's list also carries the recent changes, which are not read here).
  list: () => request<{ orbits: ArtistOrbit[] }>('/api/artist-orbits').then((r) => r.orbits),
  // The CSV text of the orbits as they are stored (the browser downloads it).
  csvExport: async (): Promise<string> => {
    const init = await outgoing();
    const res = await fetch('/api/artist-orbits/csv', init);
    if (!res.ok) throw new Error(`Request failed with HTTP ${res.status}`);
    return res.text();
  },
  csvPreview: (csv: string) => request<OrbitsCsvPreview>('/api/artist-orbits/csv/preview', post({ csv })),
  csvApply: (csv: string) => request<{ change: ArtistOrbitChange | null }>('/api/artist-orbits/csv/apply', post({ csv })).then((r) => r.change),
  // Takes back one orbit change (the change id from csvApply).
  undo: (id: string) => request<{ change: ArtistOrbitChange }>(`/api/artist-orbits/undo/${encodeURIComponent(id)}`, post()).then((r) => r.change),
};

// Genres of the acts you saw: the music-story file, then MusicBrainz on request.
// What GET /api/artist-genres returns. The change log and the collisions come
// only to the owner.
export interface GenresList {
  genres: ArtistGenres[];
  hasMap: boolean;
  known: KnownGenre[];
  csvUndo: { at: string; count: number } | null;
  vocabulary: GenreVocabulary;
  map: GenreMapEntry[];
  vocabularyChanges?: GenreVocabChange[];
  collisions?: GenreCollision[];
}

const vocabWrite = (operation: string, body: Record<string, unknown>) =>
  request<{ change: GenreVocabChange }>(`/api/artist-genres/vocabulary/${operation}`, post(body)).then((r) => r.change);

export const genresApi = {
  list: () => request<GenresList>('/api/artist-genres'),
  // The owner's genre vocabulary (docs/archive/genre-vocabulary.md section 6).
  // Each write returns the change it recorded, which undoVocabulary takes back.
  // family is a family's key ('family:house') or name; a new genre goes in it (genre-taxonomy-phase-a.md section 6).
  createGenre: (name: string, parent?: string | null, family?: string | null) => vocabWrite('create', { name, parent, family }),
  renameGenre: (genre: string, name: string) => vocabWrite('rename', { genre, name }),
  addGenreAlias: (genre: string, alias: string) => vocabWrite('alias-add', { genre, alias }),
  removeGenreAlias: (genre: string, alias: string) => vocabWrite('alias-remove', { genre, alias }),
  // null clears the owner's group: it comes from the genre map again.
  setGenreParent: (genre: string, parent: string | null) => vocabWrite('parent', { genre, parent }),
  // null or '' clears the family: the genre is "Not grouped" (genre-taxonomy-phase-a.md section 6).
  setGenreFamily: (genre: string, family: string | null) => vocabWrite('family', { genre, family }),
  // A link's strength is above 0 and up to 1. A secondary family's target is a family key; the others take a genre key.
  addGenreRelation: (source: string, target: string, type: GenreRelationType, weight: number) =>
    vocabWrite('relation-add', { source, target, type, weight }),
  removeGenreRelation: (source: string, target: string, type: GenreRelationType) =>
    vocabWrite('relation-remove', { source, target, type }),
  setGenreRelationWeight: (source: string, target: string, type: GenreRelationType, weight: number) =>
    vocabWrite('relation-weight', { source, target, type, weight }),
  addGenreUmbrella: (genre: string, umbrella: string) => vocabWrite('umbrella-add', { genre, umbrella }),
  removeGenreUmbrella: (genre: string, umbrella: string) => vocabWrite('umbrella-remove', { genre, umbrella }),
  pickGenreSpelling: (key: string, spelling: string) => vocabWrite('spelling', { key, spelling }),
  previewGenreMerge: (drop: string, keep: string) =>
    request<{ plan: GenreMergePlan }>('/api/artist-genres/vocabulary/merge-preview', post({ drop, keep })).then((r) => r.plan),
  mergeGenres: (drop: string, keep: string) =>
    request<{ plan: GenreMergePlan; change: GenreVocabChange }>('/api/artist-genres/vocabulary/merge', post({ drop, keep })),
  undoVocabulary: (id: string) =>
    request<{ change: GenreVocabChange }>(`/api/artist-genres/vocabulary/undo/${encodeURIComponent(id)}`, post()).then((r) => r.change),
  vocabCsvPreview: (rows: GenreVocabCsvRow[]) =>
    request<{ preview: GenreVocabCsvPreview }>('/api/artist-genres/vocabulary/csv/preview', post({ rows })).then((r) => r.preview),
  vocabCsvApply: (rows: GenreVocabCsvRow[]) =>
    request<{ preview: GenreVocabCsvPreview; change: GenreVocabChange | null }>('/api/artist-genres/vocabulary/csv/apply', post({ rows })),
  relationsCsvPreview: (rows: GenreRelationsCsvRow[]) =>
    request<{ preview: GenreRelationsCsvPreview }>('/api/artist-genres/relations/csv/preview', post({ rows })).then((r) => r.preview),
  relationsCsvApply: (rows: GenreRelationsCsvRow[]) =>
    request<{ preview: GenreRelationsCsvPreview; change: GenreVocabChange | null }>('/api/artist-genres/relations/csv/apply', post({ rows })),
  // Bill links (genre taxonomy release 3, section 7): the owner previews, then applies, learned links.
  previewLineupLinks: () =>
    request<{ preview: LineupLinksPreview }>('/api/artist-genres/relations/lineup/preview', post()).then((r) => r.preview),
  applyLineupLinks: () =>
    request<{ preview: LineupLinksPreview; change: GenreVocabChange | null }>('/api/artist-genres/relations/lineup/apply', post()),
  // The CSV text of the acts you can give genres (the browser downloads it).
  csvExport: async (): Promise<string> => {
    const init = await outgoing();
    const res = await fetch('/api/artist-genres/csv/export', init);
    if (!res.ok) throw new Error(`Request failed with HTTP ${res.status}`);
    return res.text();
  },
  csvPreview: (rows: unknown[]) =>
    request<{ changes: unknown[]; skipped: Array<{ line: number; name: string; reason: string }> }>('/api/artist-genres/csv/preview', post({ rows })),
  csvApply: (rows: unknown[], overwrite: string[]) =>
    request<{ saved: number; skipped: Array<{ line: number; name: string; reason: string }>; batchId: string | null }>(
      '/api/artist-genres/csv/apply',
      post({ rows, overwrite }),
    ),
  csvUndo: () => request<{ restored: number; leftAlone: string[] }>('/api/artist-genres/csv/undo', post()),
  setOwn: (key: string, styles: string[]) =>
    request<{ row: ArtistGenres }>(`/api/artist-genres/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ styles }) }).then(
      (r) => r.row,
    ),
  resetOwn: (key: string) =>
    request<unknown>(`/api/artist-genres/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ reset: true }) }),
  undo: (key: string) =>
    request<{ restored: ArtistGenres | null; rows: ArtistGenres[] }>(`/api/artist-genres/${encodeURIComponent(key)}/undo`, post()),
  importMusicStory: (file: unknown) =>
    request<{ matched: number; seen: number; inFile: number; mapTags: number }>('/api/artist-genres/music-story', post(file)),
  musicBrainz: (keys: string[]) =>
    request<{ genres: ArtistGenres[] }>('/api/artist-genres/musicbrainz', post({ keys })).then((r) => r.genres),
  // The lineup of one of your events and the genre rows of its acts (GET /api/events/:id/lineup-genres). Reads only.
  getLineupGenres: (eventId: string) => request<LineupGenres>(`/api/events/${encodeURIComponent(eventId)}/lineup-genres`),
};

// One act on an event's lineup, as GET /api/events/:id/lineup-genres sends it.
export interface LineupGenresAct {
  key: string;
  name: string;
  alias?: string;
  stages: string[];
  days: string[];
  status?: 'billed' | 'performed'; // absent when no source stored one
  slotId?: string;
}

// What GET /api/events/:id/lineup-genres returns.
export interface LineupGenres {
  acts: LineupGenresAct[];
  genres: ArtistGenres[];
}
