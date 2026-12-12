// getMe and getMeWithSoundSettings read the user row, the plan, the badges
// and the shown connections in ONE batch; a batch that fails (a database
// missing something one of them reads) is read again by the separate reads,
// and a user that is not there is a 404, not a reason to read again.

import { describe, expect, it } from "vitest";

import { createMockD1 } from "@/lib/__tests__/mock-d1";
import { ServiceError } from "@/lib/service-error";
import {
  getMe,
  getMeWithSoundSettings,
  meStatements,
  parseMe,
} from "../user.service";

const USER_ID = "user-1";

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: USER_ID,
    username: "ada",
    display_name: "Ada",
    avatar_url: "https://img.test/a.png",
    created_at: "2026-01-01",
    sound_settings: '{"volume":1}',
    share_activity: 1,
    ...overrides,
  };
}

function meDb(row: Record<string, unknown> | null = userRow()) {
  const db = createMockD1();
  db.mockQuery("FROM users WHERE id = ?", { results: row ? [row] : [] });
  db.mockQuery("FROM user_connections", {
    results: [
      {
        provider: "steam",
        external_id: "42",
        display_name: "ada",
        profile_url: "https://steam.test/ada",
        avatar_url: null,
        show_on_profile: 1,
        metadata: null,
        verified_at: "2026-01-02",
      },
    ],
  });
  return db;
}

/** `db`, whose first batch fails the way a database missing a column does. */
function failingFirstBatch(db: ReturnType<typeof createMockD1>) {
  const batch = db.batch.bind(db);
  let calls = 0;
  db.batch = async (statements) => {
    calls += 1;
    if (calls === 1) throw new Error("no such column: pronouns");
    return batch(statements);
  };
  return db;
}

describe("getMeWithSoundSettings", () => {
  it("reads the row, the plan, the badges and the connections in one batch", async () => {
    const db = meDb();

    const { profile, soundSettings } = await getMeWithSoundSettings(
      db as never,
      USER_ID,
    );

    expect(db.batches).toEqual([4]);
    expect(profile).toMatchObject({
      id: USER_ID,
      username: "ada",
      connections: [{ provider: "steam" }],
    });
    expect(profile.entitlement).toBeDefined();
    expect(profile.badges).toBeDefined();
    expect(soundSettings).toBe('{"volume":1}');
    // The sound settings are the user's own: not part of the profile.
    expect(profile).not.toHaveProperty("sound_settings");
  });

  it("is what getMe answers, without the sound settings", async () => {
    const profile = await getMe(meDb() as never, USER_ID);
    const both = await getMeWithSoundSettings(meDb() as never, USER_ID);

    expect(profile).toEqual(both.profile);
  });

  it("falls back to the separate reads when the batch fails, and answers the same", async () => {
    const whole = await getMeWithSoundSettings(meDb() as never, USER_ID);

    const db = failingFirstBatch(meDb());
    const apart = await getMeWithSoundSettings(db as never, USER_ID);

    expect(apart).toEqual(whole);
    // The row and the connections each by their own query; the plan and
    // badges as the batch of two they always were.
    expect(db.getCalls("FROM users WHERE id = ?")).toHaveLength(1);
    expect(db.getCalls("FROM user_connections")).toHaveLength(1);
    expect(db.batches).toEqual([2]);
  });

  it("answers 404 for a missing user without reading again", async () => {
    const db = meDb(null);

    await expect(getMe(db as never, USER_ID)).rejects.toMatchObject({
      status: 404,
    });
    await expect(getMe(db as never, USER_ID)).rejects.toBeInstanceOf(
      ServiceError,
    );
    expect(db.batches).toEqual([4, 4]);
  });
});

describe("meStatements and parseMe", () => {
  it("are four statements, read in order from their results", () => {
    const db = meDb();

    expect(meStatements(db as never, USER_ID)).toHaveLength(4);
    const parsed = parseMe([
      { results: [userRow({ sound_settings: null })] },
      { results: [] },
      { results: [] },
      { results: [] },
    ] as never);

    expect(parsed.soundSettings).toBeNull();
    expect(parsed.profile).toMatchObject({ id: USER_ID, connections: [] });
    expect(() => parseMe([{ results: [] }] as never)).toThrow(ServiceError);
  });
});
