import type { D1Database } from "@cloudflare/workers-types";

/**
 * `users.pronouns` predates the migrations folder (which starts at 004) and
 * has no migration of its own: SQLite cannot `ADD COLUMN IF NOT EXISTS`, so a
 * plain migration would fail on every database that already has the column.
 * The base schema (d1_schema.sql) defines it. A database that lacks it is
 * repaired lazily, from the failure itself: the happy path pays nothing, and
 * the repair runs at most once per isolate.
 */
let pronounsColumnEnsured = false;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.toLowerCase() : "";
}

export function isMissingPronounsColumnError(error: unknown): boolean {
  return errorMessage(error).includes("no such column: pronouns");
}

function isDuplicatePronounsColumnError(error: unknown): boolean {
  return errorMessage(error).includes("duplicate column name: pronouns");
}

async function addPronounsColumn(db: D1Database): Promise<void> {
  try {
    await db.prepare("ALTER TABLE users ADD COLUMN pronouns TEXT").run();
  } catch (error) {
    if (!isDuplicatePronounsColumnError(error)) throw error;
  }
  pronounsColumnEnsured = true;
}

/**
 * Runs a statement that touches `users.pronouns`. If it fails because the
 * column is missing, adds the column and runs it once more.
 */
export async function withPronounsColumn<T>(
  db: D1Database,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (pronounsColumnEnsured || !isMissingPronounsColumnError(error)) {
      throw error;
    }
    await addPronounsColumn(db);
    return run();
  }
}

/** Test hook: forget that the column was added. */
export function resetPronounsColumnEnsured(): void {
  pronounsColumnEnsured = false;
}
