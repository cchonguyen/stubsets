// Layout for the Photos view of Ranking > Artists (docs/specs/artist-photo-showcase.md §5).
// Every tile is square. On the wide grid (6 columns) #1 takes 3×3 cells, #2 takes 2×2 and everyone else 1×1,
// so the first three rows hold 7 artists and each further row 6 more. The count shown is the largest of
// 7, 13, 19 that the member has artists for; fewer than 7 shows them all with #1 at 2×2. The narrow grid
// (2 columns, under 700 px) keeps the same count with #1 at 2×2 and the rest 1×1.

export const TILE_COUNTS = [7, 13, 19] as const;
export type TileColumns = 6 | 2;

export interface TilePlacement {
  /** 0-based position in the ranking (0 is #1). */
  index: number;
  /** 1-based grid column and row of the tile's top-left cell. */
  col: number;
  row: number;
  /** Width and height in cells (tiles are square). */
  span: number;
}

export interface TileLayout {
  count: number;
  rows: number;
  tiles: TilePlacement[];
}

/** How many artists the Photos view shows for a member with `available` ranked artists. */
export function tileCount(available: number): number {
  const n = Math.max(0, Math.floor(available));
  if (n < TILE_COUNTS[0]) return n;
  let count: number = TILE_COUNTS[0];
  for (const c of TILE_COUNTS) if (c <= n) count = c;
  return count;
}

const spanFor = (index: number, count: number, columns: TileColumns): number => {
  if (index === 0) return columns === 6 && count >= TILE_COUNTS[0] ? 3 : Math.min(2, columns);
  if (index === 1 && columns === 6 && count >= TILE_COUNTS[0]) return 2;
  return 1;
};

/** Places each tile at the first free spot, row by row, so the big tiles sit top-left and the small ones fill around them. */
export function placeTiles(available: number, columns: TileColumns): TileLayout {
  const count = tileCount(available);
  const taken: boolean[][] = [];
  const free = (r: number, c: number) => !taken[r]?.[c];
  const fits = (r: number, c: number, s: number) => {
    if (c + s > columns) return false;
    for (let dr = 0; dr < s; dr++) for (let dc = 0; dc < s; dc++) if (!free(r + dr, c + dc)) return false;
    return true;
  };
  const tiles: TilePlacement[] = [];
  let rows = 0;
  for (let index = 0; index < count; index++) {
    const span = spanFor(index, count, columns);
    let placed = false;
    for (let r = 0; !placed; r++) {
      for (let c = 0; c < columns && !placed; c++) {
        if (!fits(r, c, span)) continue;
        for (let dr = 0; dr < span; dr++) {
          taken[r + dr] ??= [];
          for (let dc = 0; dc < span; dc++) taken[r + dr][c + dc] = true;
        }
        tiles.push({ index, col: c + 1, row: r + 1, span });
        rows = Math.max(rows, r + span);
        placed = true;
      }
    }
  }
  return { count, rows, tiles };
}

// Zero tape, zero resting tilt: every tile sits flush in its poster grid with corner tabs and editorial scrim.
export interface TileLook {
  tilt: number;
  tape: boolean;
  label: 'paper' | 'second';
}

export function tileLook(index: number): TileLook {
  return { tilt: 0, tape: false, label: index % 2 === 0 ? 'paper' : 'second' };
}
