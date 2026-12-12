import { logger } from "@/lib/logger";

/** Share of reads whose serving replica is logged. */
const SAMPLE_RATE = 0.1;

/**
 * Logs, for a sample of reads, which D1 instance answered a read-replica
 * session: the region and colo, whether it was the primary, and the time
 * spent in SQL. Read lag is judged from these lines.
 */
export function logReplicaRead(
  route: string,
  meta: Partial<D1Meta> | undefined,
  random: () => number = Math.random,
): void {
  if (!meta || random() >= SAMPLE_RATE) return;
  logger.info("D1 replica read", {
    route,
    served_by_region: meta.served_by_region ?? null,
    served_by_colo: meta.served_by_colo ?? null,
    served_by_primary: meta.served_by_primary ?? null,
    sql_duration_ms: meta.timings?.sql_duration_ms ?? null,
  });
}
