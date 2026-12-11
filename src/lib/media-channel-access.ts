/**
 * Channel access for media reads, remembered for a few seconds.
 *
 * A message list shows many attachments of one channel at once, and each
 * image is its own request; `requireChannelAccess` is several D1 reads. A
 * media capability cannot stand in for it: the client signs caps itself
 * with a grant key that covers every URL, so a cap proves who is asking and
 * that the grant is live, not that the user may read this channel (see
 * attachments/$.ts). So the check stays, but one in-flight or recent
 * "allowed" per (user, channel) answers the requests that arrive together.
 * Only an "allowed" is kept, so a denial (and a user just added) is never
 * stale, and a removed member reads for at most this long.
 */
import { requireChannelAccess } from "@/lib/require-channel-access";
import { singleFlight } from "@/lib/single-flight";

export const MEDIA_ACCESS_MEMO_MS = 10_000;
const MAX_ENTRIES = 500;

type Access = { serverId: string | null };
type Outcome = { access: Access } | { denied: number };

const allowed = new Map<string, { access: Access; until: number }>();
const inFlight = new Map<string, Promise<Outcome>>();

export function clearMediaAccessMemo(): void {
  allowed.clear();
  inFlight.clear();
}

function remember(key: string, access: Access, now: number): void {
  if (allowed.size >= MAX_ENTRIES) {
    for (const [entry, value] of allowed) {
      if (value.until <= now) allowed.delete(entry);
    }
    if (allowed.size >= MAX_ENTRIES) {
      const oldest = allowed.keys().next().value;
      if (oldest !== undefined) allowed.delete(oldest);
    }
  }
  allowed.set(key, { access, until: now + MEDIA_ACCESS_MEMO_MS });
}

/** The channel access of `userId`, or a fresh 403 for each caller to send. */
export async function requireMediaChannelAccess(
  userId: string,
  channelId: string,
  now: number = Date.now(),
): Promise<Access | Response> {
  const key = `${userId}\0${channelId}`;
  const known = allowed.get(key);
  if (known && known.until > now) return known.access;
  allowed.delete(key);

  const outcome = await singleFlight(
    inFlight,
    key,
    async (): Promise<Outcome> => {
      const access = await requireChannelAccess(userId, channelId);
      if (access instanceof Response) return { denied: access.status };
      remember(key, access, now);
      return { access };
    },
  );
  if ("denied" in outcome) {
    return Response.json(
      { error: "Channel not found or access denied" },
      { status: outcome.denied },
    );
  }
  return outcome.access;
}
