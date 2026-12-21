import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import schema from "../../d1_schema.sql?raw";
import { deleteCategory } from "../../src/services/category.service";

// deleteCategory against miniflare's D1: it only touches the server it was
// asked about.

const db = env.DB as unknown as D1Database;

async function run(sql: string, ...binds: unknown[]) {
  await db
    .prepare(sql)
    .bind(...binds)
    .run();
}

beforeAll(async () => {
  const statements = schema
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
  for (const statement of statements) await db.prepare(statement).run();
  for (const id of ["owner"]) {
    await run(
      `INSERT OR IGNORE INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, ?)`,
      id,
      id,
      id,
      new Date().toISOString(),
    );
  }
});

/** A server with one category holding one channel. */
async function newServer() {
  const serverId = `server-${crypto.randomUUID()}`;
  const categoryId = `category-${crypto.randomUUID()}`;
  const channelId = `text-${crypto.randomUUID()}`;
  await run(
    `INSERT INTO servers (id, name, owner_id) VALUES (?, 'Categories', 'owner')`,
    serverId,
  );
  await run(
    `INSERT INTO categories (id, server_id, name, rank) VALUES (?, ?, 'Text', 0)`,
    categoryId,
    serverId,
  );
  await run(
    `INSERT INTO channels (id, server_id, name, channel_type, category_id) VALUES (?, ?, 'general', 'text', ?)`,
    channelId,
    serverId,
    categoryId,
  );
  return { serverId, categoryId, channelId };
}

async function categoryOf(channelId: string) {
  const row = await db
    .prepare(`SELECT category_id FROM channels WHERE id = ?`)
    .bind(channelId)
    .first<{ category_id: string | null }>();
  return row?.category_id;
}

async function exists(categoryId: string) {
  return (
    (await db
      .prepare(`SELECT 1 FROM categories WHERE id = ?`)
      .bind(categoryId)
      .first()) !== null
  );
}

describe("deleteCategory", () => {
  it("leaves another server's category and channels alone", async () => {
    const mine = await newServer();
    const theirs = await newServer();

    await deleteCategory(db, mine.serverId, "owner", theirs.categoryId);

    expect(await categoryOf(theirs.channelId)).toBe(theirs.categoryId);
    expect(await exists(theirs.categoryId)).toBe(true);
    expect(await categoryOf(mine.channelId)).toBe(mine.categoryId);
  });

  it("removes its own category and unfiles its channels", async () => {
    const mine = await newServer();

    await deleteCategory(db, mine.serverId, "owner", mine.categoryId);

    expect(await categoryOf(mine.channelId)).toBeNull();
    expect(await exists(mine.categoryId)).toBe(false);
  });
});
