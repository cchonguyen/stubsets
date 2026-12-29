// Pure helpers for the Manage list kit: search folding, sorting, letter groups and numbered pages.
// No React and no DOM. The list components in src/components/manage/ call these.

export const PAGE_SIZE = 50;

export type SortKey = 'az' | 'za' | 'count' | 'secondaryCount' | 'recent';

export interface ListItem {
  id: string;
  name: string;
  count?: number;
  secondaryCount?: number;
  updatedAt?: string | null;
}

// Lowercases, strips diacritics, trims and collapses runs of spaces so that "Rüfüs" matches "rufus".
export function foldName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

// Keeps items whose folded name, or any folded extra string (such as an AKA), contains the folded query.
export function filterItems<T extends ListItem>(
  items: T[],
  query: string,
  extra?: (item: T) => Array<string | null | undefined>,
): T[] {
  const q = foldName(query);
  if (!q) return items;
  return items.filter((item) => {
    if (foldName(item.name).includes(q)) return true;
    const more = extra ? extra(item) : [];
    return more.some((s) => typeof s === 'string' && foldName(s).includes(q));
  });
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function byName(a: ListItem, b: ListItem): number {
  return collator.compare(a.name, b.name);
}

function timeOf(item: ListItem): number {
  if (!item.updatedAt) return Number.NaN;
  return Date.parse(item.updatedAt);
}

// Returns a new array. Ties always fall back to name ascending.
export function sortItems<T extends ListItem>(items: T[], sort: SortKey): T[] {
  const copy = [...items];
  switch (sort) {
    case 'az':
      return copy.sort(byName);
    case 'za':
      return copy.sort((a, b) => byName(b, a));
    case 'count':
      return copy.sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || byName(a, b));
    case 'secondaryCount':
      return copy.sort((a, b) => (b.secondaryCount ?? 0) - (a.secondaryCount ?? 0) || (b.count ?? 0) - (a.count ?? 0) || byName(a, b));
    case 'recent':
      return copy.sort((a, b) => {
        const ta = timeOf(a);
        const tb = timeOf(b);
        const na = Number.isNaN(ta);
        const nb = Number.isNaN(tb);
        if (na !== nb) return na ? 1 : -1;
        if (!na && ta !== tb) return tb - ta;
        return byName(a, b);
      });
  }
}

// The section letter for a name: its first character, uppercased, when that is A to Z; otherwise '#'.
export function letterOf(name: string): string {
  const first = foldName(name).charAt(0).toUpperCase();
  return /^[A-Z]$/.test(first) ? first : '#';
}

// Groups consecutive items that share a letter, keeping the order given.
export function groupByLetter<T extends ListItem>(items: T[]): Array<{ letter: string; items: T[] }> {
  const groups: Array<{ letter: string; items: T[] }> = [];
  for (const item of items) {
    const letter = letterOf(item.name);
    const last = groups[groups.length - 1];
    if (last && last.letter === letter) last.items.push(item);
    else groups.push({ letter, items: [item] });
  }
  return groups;
}

// Number of pages; an empty list still has one page.
export function pageCount(total: number, size = PAGE_SIZE): number {
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;
  return Math.max(1, Math.ceil(safeTotal / size));
}

// Keeps a page number inside 1..pageCount. A non-finite page becomes 1.
export function clampPage(page: number, total: number, size = PAGE_SIZE): number {
  if (!Number.isFinite(page)) return 1;
  return Math.min(pageCount(total, size), Math.max(1, Math.trunc(page)));
}

// The rows for one page (1-based). The page is clamped first.
export function pageSlice<T>(items: T[], page: number, size = PAGE_SIZE): T[] {
  const p = clampPage(page, items.length, size);
  const start = (p - 1) * size;
  return items.slice(start, start + size);
}

// For each letter, the page where it first appears, in order of appearance.
export function letterPages<T extends ListItem>(sorted: T[], size = PAGE_SIZE): Array<{ letter: string; page: number }> {
  const seen = new Set<string>();
  const out: Array<{ letter: string; page: number }> = [];
  sorted.forEach((item, i) => {
    const letter = letterOf(item.name);
    if (seen.has(letter)) return;
    seen.add(letter);
    out.push({ letter, page: Math.floor(i / size) + 1 });
  });
  return out;
}

// Page buttons to show: the first and last page, the current page and its neighbours, and 'gap' where numbers are skipped.
export function pageNumbers(current: number, last: number): Array<number | 'gap'> {
  const end = Math.max(1, Math.trunc(last) || 1);
  if (end <= 7) return Array.from({ length: end }, (_, i) => i + 1);
  const at = Math.min(end, Math.max(1, Math.trunc(current) || 1));
  const shown = [...new Set([1, end, at - 1, at, at + 1])]
    .filter((n) => n >= 1 && n <= end)
    .sort((a, b) => a - b);
  const out: Array<number | 'gap'> = [];
  shown.forEach((n, i) => {
    if (i > 0 && n - shown[i - 1] > 1) out.push('gap');
    out.push(n);
  });
  return out;
}

// The count line, e.g. "51–100 of 2,512 artists". Zero total reads "No artists".
export function rangeLabel(
  page: number,
  size: number,
  shown: number,
  total: number,
  noun: { one: string; many: string },
): string {
  if (total === 0) return `No ${noun.many}`;
  const start = (page - 1) * size + 1;
  const end = start + shown - 1;
  return `${start}–${end} of ${total.toLocaleString('en-US')} ${total === 1 ? noun.one : noun.many}`;
}
