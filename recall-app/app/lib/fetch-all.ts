/**
 * Fetch every row of a Supabase/PostgREST query. A single request returns at most 1000 rows (the server's
 * max-rows cap), so a query over a table that has grown past that silently loses the NEWEST rows when it is
 * ordered oldest-first. This pages with .range() until a short page comes back.
 *
 * `page(from, to)` must build a FRESH query each call and order by a unique, stable key (for example
 * created_at then id) so rows are not skipped or repeated between pages.
 */
export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
  maxPages = 50
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < maxPages; i++) {
    const { data, error } = await page(i * pageSize, i * pageSize + pageSize - 1);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < pageSize) break;
  }
  return out;
}
