export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

interface TurnLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface GenerateTurnCredentialsInput {
  tokenId: string;
  tokenSecret: string;
  fetch: typeof globalThis.fetch;
  log: TurnLogger;
}

const STUN_SERVER: IceServer = {
  urls: ["stun:stun.cloudflare.com:3478"],
};

const TURN_TTL_SECONDS = 48 * 60 * 60;

/** A request with no full answer, body included, by now is given up. */
export const TURN_REQUEST_TIMEOUT_MS = 1_500;

/** One request for TURN servers: null when it failed or ran over the limit. */
async function requestTurnCredentials(
  input: GenerateTurnCredentialsInput,
): Promise<IceServer[] | null> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced as well as aborted, so the limit holds even if the abort does not
  // end the read.
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      input.log.warn(
        `TURN credential request reached the ${TURN_REQUEST_TIMEOUT_MS} ms limit`,
      );
      resolve(null);
      abort.abort();
    }, TURN_REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([askTurnApi(input, abort.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function askTurnApi(
  { tokenId, tokenSecret, fetch, log }: GenerateTurnCredentialsInput,
  signal: AbortSignal,
): Promise<IceServer[] | null> {
  try {
    const url = `https://rtc.live.cloudflare.com/v1/turn/keys/${tokenId}/credentials/generate-ice-servers`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenSecret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
      signal,
    });

    if (!response.ok) {
      // A wrong or rotated key would otherwise hide behind the last good set.
      log.warn(`TURN credential request answered ${response.status}`);
      // Not awaited: the join does not depend on how this ends.
      void response.body?.cancel().catch(() => undefined);
      return null;
    }

    const data = (await response.json()) as {
      iceServers?: Array<{
        urls?: string[];
        username?: string;
        credential?: string;
      }>;
    };
    if (!Array.isArray(data.iceServers) || data.iceServers.length === 0) {
      return null;
    }

    const servers = data.iceServers
      .filter((server) => server.urls && server.urls.length > 0)
      .slice(0, 2)
      .map((server) => {
        const filteredUrls = (server.urls ?? []).filter(
          (serverUrl) =>
            serverUrl.includes(":3478?transport=udp") ||
            serverUrl.includes(":443?transport=tcp") ||
            serverUrl.startsWith("stun:"),
        );

        return {
          urls:
            filteredUrls.length > 0
              ? filteredUrls
              : (server.urls ?? []).slice(0, 2),
          username: server.username,
          credential: server.credential,
        };
      });

    log.info(
      `Generated TURN credentials, count=${servers.length}, flatUrls=${servers.flatMap((server) => server.urls).length}`,
    );
    return servers.length > 0 ? servers : null;
  } catch {
    // The caller logs what it serves instead.
    return null;
  }
}

/**
 * Generated credentials are reused for this long. They are not tied to a
 * user or session (any holder may use them until they expire, 48 h after
 * generation), so sharing one set between joins hands out nothing a join
 * could not get by itself; it only takes the Cloudflare TURN API round trip
 * off the join path. A client keeps credentials at least 47 h this way, and
 * refreshes them every 45 min.
 */
export const TURN_CREDENTIAL_CACHE_MS = 60 * 60 * 1000;

/**
 * When a new set cannot be had, the last one is still handed out up to this
 * age, which leaves its holder at least 24 h.
 */
export const TURN_LAST_GOOD_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** After a failure the last good set is served this long without asking. */
export const TURN_RETRY_AFTER_FAILURE_MS = 30_000;

/**
 * Finished values only, never a pending request: a request's I/O belongs to
 * it, and waiting on another's may never end.
 */
interface TurnCacheEntry {
  /** The newest set generated, dated by when it was asked for. */
  good?: { servers: IceServer[]; askedAt: number };
  failedAt?: number;
}

const turnCredentialCache = new Map<string, TurnCacheEntry>();

function lastGood(entry: TurnCacheEntry) {
  const good = entry.good;
  return good && Date.now() - good.askedAt <= TURN_LAST_GOOD_MAX_AGE_MS
    ? good
    : undefined;
}

/**
 * The TURN servers for a join, the result kept per isolate for
 * {@link TURN_CREDENTIAL_CACHE_MS}. Callers that find nothing fresh each ask
 * for themselves. If that fails they get the last good set, and STUN when
 * there is none or TURN is not configured.
 */
export async function getCachedTurnCredentials(
  input: GenerateTurnCredentialsInput,
): Promise<IceServer[]> {
  if (!input.tokenId || !input.tokenSecret) return [STUN_SERVER];
  let entry = turnCredentialCache.get(input.tokenId);
  if (!entry) turnCredentialCache.set(input.tokenId, (entry = {}));

  const now = Date.now();
  if (entry.good && now - entry.good.askedAt < TURN_CREDENTIAL_CACHE_MS) {
    return entry.good.servers;
  }
  const justFailed =
    entry.failedAt !== undefined &&
    now - entry.failedAt < TURN_RETRY_AFTER_FAILURE_MS;
  if (!justFailed || !lastGood(entry)) {
    let askedAt = now;
    let servers = await requestTurnCredentials(input);
    // Nothing to fall back on: one more try.
    if (!servers && !lastGood(entry)) {
      askedAt = Date.now();
      servers = await requestTurnCredentials(input);
    }
    if (servers) {
      // An older answer arriving late does not replace a newer one.
      if (!entry.good || askedAt >= entry.good.askedAt) {
        entry.good = { servers, askedAt };
      }
      return servers;
    }
    entry.failedAt = Date.now();
  }

  const good = lastGood(entry);
  if (good) {
    const age = Math.round((Date.now() - good.askedAt) / 1000);
    input.log.warn(`Serving the last good TURN credentials, age ${age} s`);
    return good.servers;
  }
  input.log.warn("Serving STUN only: no TURN credentials");
  return [STUN_SERVER];
}

export function clearTurnCredentialCacheForTests(): void {
  turnCredentialCache.clear();
}
