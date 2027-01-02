// Shared PostgREST pagination helper. Live Supabase PostgREST caps any `.select()`
// response at 1,000 rows unless `.range(from, to)` or `.limit(n)` is applied.
// Always pair with a deterministic `.order(...)` (ending in a unique key or PK)
// so rows cannot be skipped or duplicated across page boundaries.

export const POSTGREST_PAGE_SIZE = 1000;
export const DEFAULT_MAX_PAGES = 20;

export interface PaginatedResult<T> {
  data: T[] | null;
  error: { code?: string; message: string } | null;
}

export interface FetchAllPagesOptions {
  pageSize?: number;
  maxPages?: number;
  onError?: (error: { code?: string; message: string }) => never;
}

export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PaginatedResult<T>>,
  opts: FetchAllPagesOptions = {},
): Promise<T[]> {
  const pageSize = opts.pageSize ?? POSTGREST_PAGE_SIZE;
  const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;
  const out: T[] = [];
  for (let page = 0; page < maxPages; page += 1) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const res = await fetchPage(from, to);
    if (res.error) {
      if (opts.onError) opts.onError(res.error);
      throw new Error(res.error.message);
    }
    const rows = res.data ?? [];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}
