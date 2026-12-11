import type { BatchedChannelAccessDecision } from "../src/lib/channel-access";

/**
 * Short-lived, in-memory answers to "is this user a member of the server" and
 * "may this user see this channel", kept by the gateway Durable Object so a
 * broadcast does not re-read D1 for the same connected users every time.
 *
 * Correctness comes from invalidation, not from the TTL: the gateway drops a
 * server's entries (`invalidateServer`) on every member, role, channel and
 * override change it hears about, before it dispatches that change. The TTL
 * only bounds a change nobody told it about: when an invalidation event
 * (`ACCESS_INVALIDATE` included) never reaches the gateway, the stale answers
 * live until their TTL runs out, at most `ACCESS_CACHE_TTL_MS` (30 s). A read
 * that started before an invalidation never writes its (possibly stale)
 * answer back: each load is stamped with the server's generation and
 * discarded if it moved meanwhile.
 *
 * Answers that were not definite (a failed D1 read, a DM-style decision with
 * no computed permissions) are returned to the caller but never cached.
 */
export const ACCESS_CACHE_TTL_MS = 30_000;

interface Timed<V> {
  value: V;
  expiresAt: number;
}

type Bucket = Map<string, Timed<unknown>>;

interface ServerEntry {
  /** "members", or `channel:<id>`; each maps user id to a timed answer. */
  buckets: Map<string, Bucket>;
}

export class ServerAccessCache {
  private readonly servers = new Map<string, ServerEntry>();
  private readonly generations = new Map<string, number>();
  private epoch = 0;
  private lastSweepAt: number;

  constructor(
    private readonly ttlMs: number = ACCESS_CACHE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {
    this.lastSweepAt = this.now();
  }

  /** Forget everything cached for one server, and any load in flight for it. */
  invalidateServer(serverId: string): void {
    this.servers.delete(serverId);
    this.generations.set(serverId, (this.generations.get(serverId) ?? 0) + 1);
  }

  /** Forget everything: for a change whose server is not known. */
  invalidateAll(): void {
    this.servers.clear();
    this.epoch += 1;
  }

  /**
   * Membership of `userIds` in `serverId`. `load` gets the ids not cached and
   * returns the definite answers it has (true member, false not a member);
   * an id it leaves out is not cached and is absent from the result.
   */
  memberships(
    serverId: string,
    userIds: readonly string[],
    load: (userIds: string[]) => Promise<ReadonlyMap<string, boolean>>,
  ): Promise<Map<string, boolean>> {
    return this.through(serverId, "members", userIds, load, () => true);
  }

  /**
   * Channel access of `userIds` in `channelId` of `serverId`. Only decisions
   * with computed permissions are cached (the server path); errors and
   * permission-less decisions are always read again.
   */
  channelAccess(
    serverId: string,
    channelId: string,
    userIds: readonly string[],
    load: (
      userIds: string[],
    ) => Promise<ReadonlyMap<string, BatchedChannelAccessDecision>>,
  ): Promise<Map<string, BatchedChannelAccessDecision>> {
    return this.through(
      serverId,
      `channel:${channelId}`,
      userIds,
      load,
      (decision) => decision.kind !== "error" && decision.permissions !== null,
    );
  }

  private async through<V>(
    serverId: string,
    bucketKey: string,
    userIds: readonly string[],
    load: (userIds: string[]) => Promise<ReadonlyMap<string, V>>,
    cacheable: (value: V) => boolean,
  ): Promise<Map<string, V>> {
    const startedAt = this.now();
    this.sweep(startedAt);

    const answers = new Map<string, V>();
    const missing: string[] = [];
    const bucket = this.servers.get(serverId)?.buckets.get(bucketKey);
    for (const userId of userIds) {
      const hit = bucket?.get(userId) as Timed<V> | undefined;
      if (hit && hit.expiresAt > startedAt) answers.set(userId, hit.value);
      else missing.push(userId);
    }
    if (missing.length === 0) return answers;

    const stamp = this.stamp(serverId);
    const loaded = await load(missing);
    const target =
      this.stamp(serverId) === stamp
        ? this.bucketFor(serverId, bucketKey)
        : null;
    // Counted from before the read began: the answer is at least this old.
    const expiresAt = startedAt + this.ttlMs;
    for (const [userId, value] of loaded) {
      answers.set(userId, value);
      if (target && cacheable(value)) target.set(userId, { value, expiresAt });
    }
    return answers;
  }

  private stamp(serverId: string): string {
    return `${this.epoch}:${this.generations.get(serverId) ?? 0}`;
  }

  private bucketFor(serverId: string, bucketKey: string): Bucket {
    let entry = this.servers.get(serverId);
    if (!entry) {
      entry = { buckets: new Map() };
      this.servers.set(serverId, entry);
    }
    let bucket = entry.buckets.get(bucketKey);
    if (!bucket) {
      bucket = new Map();
      entry.buckets.set(bucketKey, bucket);
    }
    return bucket;
  }

  /** Drops expired answers at most once per TTL, so memory follows use. */
  private sweep(now: number): void {
    if (now - this.lastSweepAt < this.ttlMs) return;
    this.lastSweepAt = now;
    for (const [serverId, entry] of this.servers) {
      for (const [bucketKey, bucket] of entry.buckets) {
        for (const [userId, timed] of bucket) {
          if (timed.expiresAt <= now) bucket.delete(userId);
        }
        if (bucket.size === 0) entry.buckets.delete(bucketKey);
      }
      if (entry.buckets.size === 0) this.servers.delete(serverId);
    }
  }
}

/** Events whose dispatch means membership, roles or channel access changed. */
const ACCESS_CHANGING_EVENTS: ReadonlySet<string> = new Set([
  "GUILD_MEMBER_ADD",
  "GUILD_MEMBER_REMOVE",
  "GUILD_MEMBER_UPDATE",
  "GUILD_UPDATE",
  "GUILD_DELETE",
  "USER_SERVERS_UPDATE",
  "CHANNEL_CREATE",
  "CHANNEL_UPDATE",
  "CHANNEL_DELETE",
  "ROLE_CREATE",
  "ROLE_UPDATE",
  "ROLE_DELETE",
  // Sent by the role routes, which change what members may do but have no
  // event of their own; nothing is dispatched to clients for it.
  "ACCESS_INVALIDATE",
]);

export function isAccessChangingEvent(event: string): boolean {
  return ACCESS_CHANGING_EVENTS.has(event);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The server an access-changing broadcast concerns, from its target or its
 * payload; null when it cannot be told (the caller then drops everything).
 */
export function accessEventServerId(body: {
  event: string;
  server_id?: string;
  data: unknown;
}): string | null {
  if (typeof body.server_id === "string" && body.server_id) {
    return body.server_id;
  }
  const data = body.data;
  if (!isRecord(data)) return null;
  for (const key of ["server_id", "guild_id"]) {
    const value = data[key];
    if (typeof value === "string" && value) return value;
  }
  // GUILD_DELETE and GUILD_UPDATE carry the server's own id.
  if (
    (body.event === "GUILD_DELETE" || body.event === "GUILD_UPDATE") &&
    typeof data.id === "string" &&
    data.id
  ) {
    return data.id;
  }
  if (isRecord(data.server) && typeof data.server.id === "string") {
    return data.server.id;
  }
  return null;
}
