import { waitUntil } from "cloudflare:workers";

/** Start a best-effort write after updating memory. Only cleanup observes
 * its completion. A slow or failed write must never hold up sign-in. */
export function putKovaCache<T extends object>(
  edge: () => Cache | null,
  url: string,
  value: T,
  ttlSeconds: number,
  latest: () => T | null,
): Promise<void> {
  async function write() {
    const cache = edge();
    if (!cache) return;
    let entry = value;
    while (true) {
      await cache.put(
        url,
        Response.json(entry, {
          headers: { "cache-control": `max-age=${ttlSeconds}` },
        }),
      );
      // A sign-out or a key rotation can overtake a pending write.
      const current = latest();
      if (!current) {
        await cache.delete(url);
        return;
      }
      if (current === entry) return;
      entry = current;
    }
  }
  const work = write().catch(() => undefined);
  try {
    waitUntil(work);
  } catch {
    // Outside a request there is no lifetime to extend.
  }
  return work;
}
