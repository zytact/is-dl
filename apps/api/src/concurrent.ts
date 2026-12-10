export const CONCURRENT_FILE_READS = 32;

export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  transform: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  const pending = items.entries();
  const worker = async () => {
    for (const [i, item] of pending) results[i] = await transform(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
