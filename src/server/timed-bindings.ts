// ── Timed D1 and KV ─────────────────────────────────────────────────────────
// Wrappers that time a binding's calls into the request's Server-Timing
// (`d1`, `kv`). `timedDatabase` is for code that holds the collector (the
// Effect edge); `timedD1` and `timedKv` find the current request's collector
// themselves and hand back the binding untouched outside a request, so
// queue consumers, alarms and scheduled jobs pay nothing.
//
// d1 is the wall-clock time at least one query was in flight, with the
// query count beside it (see server/timing). A `batch` is one span however
// many statements it carries.

import { currentTiming, type TimingCollector } from "@/server/timing";

/** The real statement behind a timed one, for `batch`. */
const statementsBehind = new WeakMap<object, D1PreparedStatement>();

function timedStatement(
  statement: D1PreparedStatement,
  timing: TimingCollector,
): D1PreparedStatement {
  const timedMethods = {
    bind: (...values: unknown[]) =>
      timedStatement(statement.bind(...values), timing),
    first: (column?: string) =>
      timing.measure("d1", () =>
        column === undefined ? statement.first() : statement.first(column),
      ),
    run: () => timing.measure("d1", () => statement.run()),
    all: () => timing.measure("d1", () => statement.all()),
    raw: (options?: { columnNames?: boolean }) =>
      timing.measure("d1", () =>
        options === undefined
          ? statement.raw()
          : statement.raw(options as { columnNames: true }),
      ),
  };
  // SAFETY: these five are every method of D1PreparedStatement; each
  // forwards its arguments and returns the result unchanged.
  const wrapped = timedMethods as unknown as D1PreparedStatement;
  statementsBehind.set(wrapped, statement);
  return wrapped;
}

/**
 * `db` with `prepare().first/run/all/raw()`, `batch` and `exec` timed into
 * `d1`. A `batch` is one span however many statements it carries.
 */
export function timedDatabase(
  db: D1Database,
  timing: TimingCollector,
): D1Database {
  const timedMethods = {
    prepare: (query: string) => timedStatement(db.prepare(query), timing),
    batch: (statements: D1PreparedStatement[]) =>
      timing.measure("d1", () =>
        db.batch(statements.map((s) => statementsBehind.get(s) ?? s)),
      ),
    exec: (query: string) => timing.measure("d1", () => db.exec(query)),
    dump: () => db.dump(),
    withSession: (constraintOrBookmark?: string) =>
      db.withSession(constraintOrBookmark),
  };
  // SAFETY: these are every method of D1Database; each forwards to `db`.
  return timedMethods as unknown as D1Database;
}

const databases = new WeakMap<
  TimingCollector,
  { raw: D1Database; timed: D1Database }
>();

/** `db`, timed into the current request's `d1` segment when there is one. */
export function timedD1(db: D1Database): D1Database;
export function timedD1<T extends Pick<D1Database, "prepare">>(db: T): T;
export function timedD1<T extends Pick<D1Database, "prepare">>(db: T): T {
  const timing = currentTiming();
  if (!timing || !db) return db;
  // SAFETY: a timed database answers every method the raw one does.
  const raw = db as unknown as D1Database;
  const known = databases.get(timing);
  if (known?.raw === raw) return known.timed as unknown as T;
  const wrapped = timedDatabase(raw, timing);
  databases.set(timing, { raw, timed: wrapped });
  return wrapped as unknown as T;
}

const KV_METHODS = new Set(["get", "put", "delete", "list", "getWithMetadata"]);

const namespaces = new WeakMap<TimingCollector, WeakMap<object, object>>();

/** `kv`, with its reads and writes timed into the current request's `kv`. */
export function timedKv<T extends object>(kv: T): T {
  const timing = currentTiming();
  if (!timing || !kv) return kv;
  let forTiming = namespaces.get(timing);
  if (!forTiming) {
    forTiming = new WeakMap();
    namespaces.set(timing, forTiming);
  }
  const known = forTiming.get(kv);
  if (known) return known as T;

  const wrapped = new Proxy(kv, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== "function") return value;
      const method = value as (...args: unknown[]) => unknown;
      if (typeof prop === "string" && KV_METHODS.has(prop)) {
        return (...args: unknown[]) =>
          timing.measure("kv", async () => method.apply(target, args));
      }
      return method.bind(target);
    },
  });
  forTiming.set(kv, wrapped);
  return wrapped;
}
