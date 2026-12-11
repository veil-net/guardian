/**
 * `work` over every item, at most `limit` at a time, in order: each worker
 * takes the next item as it finishes one, so a slow one holds up nothing but
 * itself. The results come back in the items' order; the first `work` to throw
 * rejects the whole, so a caller that wants every item tried catches in `work`.
 */
export async function inBatches<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );

  return out;
}
