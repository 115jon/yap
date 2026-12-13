import { DurableObject } from "cloudflare:workers";
import { clog } from "../src/lib/console-logger";
import {
  KOVA_REVOCATION_TTL_S,
  type CheckRequest,
  type CheckResult,
  type Marker,
  type RevokeRequest,
} from "../src/server/revocation-protocol";

const log = clog("RevocationRegistry");

interface MarkerRow extends Record<string, SqlStorageValue> {
  kind: string;
  id: string;
  at: number;
  except_session: string | null;
}

/**
 * Which sessions were signed out, read the same everywhere at once.
 *
 * KV markers reach another colo up to a minute late; this one object is the
 * authority the Worker asks when its cached "this session is live" answer is
 * gone (server/session-liveness). One instance serves the whole app
 * (`idFromName("global")`): a marker is a few bytes and expires in
 * `KOVA_REVOCATION_TTL_S`, so the table stays small, and a Durable Object's
 * single thread makes a read after a write see the write.
 *
 *   POST /revoke  { kind, id, at, except? }
 *   POST /check   { sid?, uid }  ->  { session?, user? }
 */
export class RevocationRegistry extends DurableObject {
  private readonly sql: SqlStorage;
  private static readonly TTL_MS = KOVA_REVOCATION_TTL_S * 1000;

  constructor(
    public ctx: DurableObjectState<{}>,
    public env: Cloudflare.Env,
  ) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(
        `CREATE TABLE IF NOT EXISTS markers (
          kind TEXT NOT NULL,
          id TEXT NOT NULL,
          at INTEGER NOT NULL,
          except_session TEXT,
          PRIMARY KEY (kind, id)
        )`,
      );
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }
    try {
      const path = new URL(request.url).pathname;
      const body: unknown = await request.json();
      if (path === "/revoke") return this.revoke(body);
      if (path === "/check") return this.check(body);
      return new Response("Not found", { status: 404 });
    } catch (error) {
      log.error("Error:", error);
      return new Response("Internal error", { status: 500 });
    }
  }

  private revoke(body: unknown): Response {
    const request = asRevoke(body);
    if (!request) return new Response("Bad request", { status: 400 });
    // Expired markers go on every write, so the table never outgrows the
    // revocations of the last ten minutes.
    this.sql.exec(
      "DELETE FROM markers WHERE at < ?",
      Date.now() - RevocationRegistry.TTL_MS,
    );
    this.sql.exec(
      `INSERT INTO markers (kind, id, at, except_session) VALUES (?, ?, ?, ?)
       ON CONFLICT(kind, id) DO UPDATE SET
         at = excluded.at, except_session = excluded.except_session`,
      request.kind,
      request.id,
      request.at,
      request.except ?? null,
    );
    return Response.json({ ok: true });
  }

  private check(body: unknown): Response {
    const request = asCheck(body);
    if (!request) return new Response("Bad request", { status: 400 });
    const result: CheckResult = {};
    const session = request.sid ? this.read("session", request.sid) : undefined;
    if (session) result.session = session;
    const user = this.read("user", request.uid);
    if (user) result.user = user;
    return Response.json(result);
  }

  /** The marker unless it has expired. */
  private read(kind: string, id: string): Marker | undefined {
    const row = this.sql
      .exec<MarkerRow>(
        "SELECT kind, id, at, except_session FROM markers WHERE kind = ? AND id = ? AND at >= ?",
        kind,
        id,
        Date.now() - RevocationRegistry.TTL_MS,
      )
      .toArray()[0];
    if (!row) return undefined;
    return row.except_session === null
      ? { at: row.at }
      : { at: row.at, except: row.except_session };
  }
}

function asRevoke(body: unknown): RevokeRequest | null {
  if (typeof body !== "object" || body === null) return null;
  const { kind, id, at, except } = body as Record<string, unknown>;
  if (kind !== "session" && kind !== "user") return null;
  if (typeof id !== "string" || !id) return null;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  if (except !== undefined && typeof except !== "string") return null;
  return { kind, id, at, except };
}

function asCheck(body: unknown): CheckRequest | null {
  if (typeof body !== "object" || body === null) return null;
  const { sid, uid } = body as Record<string, unknown>;
  if (typeof uid !== "string" || !uid) return null;
  if (sid !== undefined && typeof sid !== "string") return null;
  return { sid, uid };
}
