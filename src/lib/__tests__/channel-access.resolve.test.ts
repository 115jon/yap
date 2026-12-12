import type { D1Database } from "@cloudflare/workers-types";
import { describe, expect, it } from "vitest";

import { resolveChannelAccess } from "../channel-access";
import { PERMISSIONS } from "../permissions";
import { createMockD1, type MockD1 } from "./mock-d1";

// resolveChannelAccess reads the channel, the DM membership, the roles and
// the overrides in ONE db.batch, then decides in JS. The mock answers by
// statement text; the decision rules are the ones getUserChannelPermissions
// applied (everyone override, then role overrides, then the user's own).

const VIEW = PERMISSIONS.VIEW_CHANNELS;
const SEND = PERMISSIONS.SEND_MESSAGES;
const EVERYONE = "role-everyone";

interface Fixture {
  channel?: { id: string; server_id: string | null; channel_type: string };
  dmMember?: boolean;
  roles?: { id: string; permissions: number; is_default: number }[];
  overrides?: {
    channel_id?: string;
    target_id: string;
    target_type: "role" | "user";
    allow: number;
    deny: number;
  }[];
}

function dbFor(fixture: Fixture): MockD1 {
  const db = createMockD1();
  if (fixture.channel) {
    db.mockQuery("SELECT id, server_id, channel_type FROM channels", {
      results: [fixture.channel],
    });
  }
  if (fixture.dmMember) {
    db.mockQuery("FROM dm_recipients", { results: [{ present: 1 }] });
  }
  db.mockQuery("r.is_default AS is_default", { results: fixture.roles ?? [] });
  db.mockQuery("FROM channel_permission_overrides", {
    results: (fixture.overrides ?? []).map((override) => ({
      channel_id: "channel-1",
      ...override,
    })),
  });
  return db;
}

const serverChannel = {
  id: "channel-1",
  server_id: "server-1",
  channel_type: "text",
};

async function access(fixture: Fixture, userId = "user-1") {
  const db = dbFor(fixture);
  const result = await resolveChannelAccess(
    db as unknown as D1Database,
    userId,
    "channel-1",
  );
  return { result, db };
}

describe("resolveChannelAccess", () => {
  it("is one batch of four statements and nothing else", async () => {
    const { db } = await access({
      channel: serverChannel,
      roles: [{ id: EVERYONE, permissions: VIEW | SEND, is_default: 1 }],
    });

    expect(db.batches).toEqual([4]);
    expect(db.calls).toHaveLength(4);
  });

  it("keys every statement by the channel and the user only", async () => {
    const { db } = await access({ channel: serverChannel });

    for (const call of db.calls) {
      const ids = call.bindings.filter(
        (value) => value === "channel-1" || value === "user-1",
      );
      expect(ids).toHaveLength(call.bindings.length);
    }
  });

  it("returns the final permission bitfield for a server channel", async () => {
    const { result } = await access({
      channel: serverChannel,
      roles: [{ id: EVERYONE, permissions: VIEW | SEND, is_default: 1 }],
    });

    expect(result).toEqual({
      channelId: "channel-1",
      channelType: "text",
      serverId: "server-1",
      permissions: VIEW | SEND,
    });
  });

  it("applies the everyone override, then role overrides, then the user's", async () => {
    const { result } = await access({
      channel: serverChannel,
      roles: [
        { id: EVERYONE, permissions: VIEW | SEND, is_default: 1 },
        { id: "role-mod", permissions: 0, is_default: 0 },
      ],
      overrides: [
        // everyone loses SEND, mod gets it back, the user loses it again.
        { target_id: EVERYONE, target_type: "role", allow: 0, deny: SEND },
        { target_id: "role-mod", target_type: "role", allow: SEND, deny: 0 },
        { target_id: "user-1", target_type: "user", allow: 0, deny: SEND },
      ],
    });

    expect(result?.permissions).toBe(VIEW);
  });

  it("lets a role override beat the everyone override", async () => {
    const { result } = await access({
      channel: serverChannel,
      roles: [
        { id: EVERYONE, permissions: VIEW | SEND, is_default: 1 },
        { id: "role-mod", permissions: 0, is_default: 0 },
      ],
      overrides: [
        { target_id: EVERYONE, target_type: "role", allow: 0, deny: SEND },
        { target_id: "role-mod", target_type: "role", allow: SEND, deny: 0 },
      ],
    });

    expect(result?.permissions).toBe(VIEW | SEND);
  });

  it("ignores a role override for a role the user does not hold", async () => {
    const { result } = await access({
      channel: serverChannel,
      roles: [{ id: EVERYONE, permissions: VIEW | SEND, is_default: 1 }],
      overrides: [
        { target_id: "role-other", target_type: "role", allow: 0, deny: VIEW },
      ],
    });

    expect(result?.permissions).toBe(VIEW | SEND);
  });

  it("denies a member whose final permissions lack VIEW_CHANNELS", async () => {
    const { result } = await access({
      channel: serverChannel,
      roles: [{ id: EVERYONE, permissions: VIEW | SEND, is_default: 1 }],
      overrides: [
        { target_id: EVERYONE, target_type: "role", allow: 0, deny: VIEW },
      ],
    });

    expect(result).toBeNull();
  });

  it("denies a user with no roles (not a member)", async () => {
    const { result } = await access({ channel: serverChannel, roles: [] });

    expect(result).toBeNull();
  });

  it("lets ADMINISTRATOR through whatever the overrides say", async () => {
    const { result } = await access({
      channel: serverChannel,
      roles: [
        { id: EVERYONE, permissions: 0, is_default: 1 },
        {
          id: "role-admin",
          permissions: PERMISSIONS.ADMINISTRATOR,
          is_default: 0,
        },
      ],
      overrides: [
        { target_id: EVERYONE, target_type: "role", allow: 0, deny: VIEW },
      ],
    });

    expect(result?.permissions).toBe(PERMISSIONS.ADMINISTRATOR);
  });

  it("returns null for a channel that does not exist", async () => {
    const { result } = await access({});

    expect(result).toBeNull();
  });

  it("gives a DM recipient access with no permissions, and anyone else none", async () => {
    const dm = { id: "channel-1", server_id: null, channel_type: "dm" };

    const recipient = await access({ channel: dm, dmMember: true });
    expect(recipient.result).toEqual({
      channelId: "channel-1",
      channelType: "dm",
      serverId: null,
      permissions: null,
    });
    expect(recipient.db.batches).toEqual([4]);

    const stranger = await access({ channel: dm, dmMember: false });
    expect(stranger.result).toBeNull();
  });

  it("fails closed when D1 fails", async () => {
    const broken = {
      prepare() {
        throw new Error("D1 unavailable");
      },
    } as unknown as D1Database;

    expect(
      await resolveChannelAccess(broken, "user-1", "channel-1"),
    ).toBeNull();
  });
});
