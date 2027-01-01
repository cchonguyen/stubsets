// Shared print press palettes for Gig Poster Studio and Explore > Artists > Photos.
// Pure constants: zero DOM, zero React, zero Node imports (safe for both browser and Worker).

export type PosterPressId = 'riso_classic' | 'stubsets_native' | 'hatch_ochre' | 'acid_club' | 'thermal_ink';

export interface PosterPress {
  id: PosterPressId;
  label: string;
  paper: string;
  ink: string;
  inkMuted: string;
  spot1: string;
  spot2: string;
  isDark: boolean;
  blendMode: 'multiply' | 'screen';
}

export const POSTER_PRESSES: readonly PosterPress[] = [
  {
    id: 'riso_classic',
    label: 'Riso Classic',
    paper: '#F4EFE6',
    ink: '#16141A',
    inkMuted: '#57534E',
    spot1: '#1E40AF',
    spot2: '#C81463',
    isDark: false,
    blendMode: 'multiply',
  },
  {
    id: 'stubsets_native',
    label: 'StubSets Native',
    paper: '#0E0E12',
    ink: '#EDEDF0',
    inkMuted: '#A1A1AA',
    spot1: '#A78BFA',
    spot2: '#F472B6',
    isDark: true,
    blendMode: 'screen',
  },
  {
    id: 'hatch_ochre',
    label: 'Hatch Ochre',
    paper: '#EFE7D6',
    ink: '#1C1917',
    inkMuted: '#57534E',
    spot1: '#C2410C',
    spot2: '#0F766E',
    isDark: false,
    blendMode: 'multiply',
  },
  {
    id: 'acid_club',
    label: 'Acid Warehouse',
    paper: '#0A0A0D',
    ink: '#F4F4F5',
    inkMuted: '#A1A1AA',
    spot1: '#C4F82A',
    spot2: '#38BDF8',
    isDark: true,
    blendMode: 'screen',
  },
  {
    id: 'thermal_ink',
    label: 'Thermal Receipt',
    paper: '#F6F5F0',
    ink: '#111113',
    inkMuted: '#52525B',
    spot1: '#DC2626',
    spot2: '#52525B',
    isDark: false,
    blendMode: 'multiply',
  },
];

const PRESS_BY_ID = new Map<PosterPressId, PosterPress>(POSTER_PRESSES.map((p) => [p.id, p]));

export function pressById(id: PosterPressId): PosterPress {
  return PRESS_BY_ID.get(id) ?? POSTER_PRESSES[0];
}
