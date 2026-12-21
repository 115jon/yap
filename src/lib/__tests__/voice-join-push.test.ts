import { describe, expect, it } from "vitest";

import type {
  NotificationLevel,
  NotificationSetting,
} from "../notification-levels";
import {
  VOICE_JOIN_COOLDOWN_MS,
  VOICE_JOIN_GROUP_MAX,
  VoiceJoinTracker,
  decideVoiceJoinPush,
  planVoiceJoinPushes,
  voiceJoinPushEnabled,
  voiceJoinSettingsSkip,
  voiceJoinText,
  voiceJoinTitle,
  type VoiceJoinRecipient,
} from "../voice-join-push";

const NOW = Date.parse("2026-12-01T12:00:00Z");

function setting(
  targetType: "server" | "channel",
  patch: Partial<NotificationSetting> = {},
): NotificationSetting {
  return {
    target_type: targetType,
    target_id: `${targetType}-1`,
    level: null,
    muted: false,
    muted_until: null,
    ...patch,
  };
}

function recipient(
  patch: Partial<VoiceJoinRecipient> = {},
): VoiceJoinRecipient {
  return {
    userId: "rae",
    dnd: false,
    voiceJoinNotify: true,
    canSee: true,
    channel: null,
    server: null,
    blockedJoinerIds: new Set(),
    ...patch,
  };
}

const none = new Set<string>();

describe("VoiceJoinTracker", () => {
  it("opens a window on the first join and adds the rest to it", () => {
    const tracker = new VoiceJoinTracker();
    expect(tracker.recordJoin("c1", "ana", NOW)).toBe("opened");
    expect(tracker.recordJoin("c1", "ben", NOW + 1_000)).toBe("added");
    expect(tracker.hasWindow("c1")).toBe(true);
    // Another channel has its own window.
    expect(tracker.recordJoin("c2", "cy", NOW + 1_500)).toBe("opened");
  });

  it("ignores the same person in the same channel for two minutes", () => {
    const tracker = new VoiceJoinTracker();
    expect(tracker.recordJoin("c1", "ana", NOW)).toBe("opened");
    tracker.closeWindow("c1", new Set(["ana"]), NOW + 6_000);
    // A reconnect flap or a rejoin does not open a new window.
    expect(tracker.recordJoin("c1", "ana", NOW + 30_000)).toBe("ignored");
    expect(tracker.hasWindow("c1")).toBe(false);
    expect(
      tracker.recordJoin("c1", "ana", NOW + VOICE_JOIN_COOLDOWN_MS - 1),
    ).toBe("ignored");
    // The cooldown is per channel and per person.
    expect(tracker.recordJoin("c2", "ana", NOW + 30_000)).toBe("opened");
    expect(tracker.recordJoin("c1", "ben", NOW + 40_000)).toBe("opened");
    // After two minutes they are announced again.
    expect(
      tracker.recordJoin("c1", "ana", NOW + VOICE_JOIN_COOLDOWN_MS + 1),
    ).toBe("added");
  });

  it("does not count a roster that is replayed rather than joined", () => {
    const tracker = new VoiceJoinTracker();
    expect(
      tracker.recordJoin("c1", "ana", NOW, NOW - VOICE_JOIN_COOLDOWN_MS),
    ).toBe("ignored");
    expect(tracker.hasWindow("c1")).toBe(false);
    expect(tracker.recordJoin("c1", "ana", NOW, NOW - 2_000)).toBe("opened");
  });

  it("groups cumulatively: joiners of the last two minutes still present, in join order", () => {
    const tracker = new VoiceJoinTracker();
    tracker.recordJoin("c1", "ana", NOW);
    tracker.recordJoin("c1", "ben", NOW + 2_000);
    tracker.recordJoin("c1", "cy", NOW + 5_000);
    expect(
      tracker.closeWindow("c1", new Set(["ana", "ben", "cy"]), NOW + 6_000),
    ).toEqual(["ana", "ben", "cy"]);
    expect(tracker.hasWindow("c1")).toBe(false);

    // A later window adds to the same group, and drops whoever left.
    expect(tracker.recordJoin("c1", "dee", NOW + 60_000)).toBe("opened");
    expect(
      tracker.closeWindow("c1", new Set(["ana", "cy", "dee"]), NOW + 66_000),
    ).toEqual(["ana", "cy", "dee"]);

    // Past two minutes the earlier joiners age out of the group.
    expect(tracker.recordJoin("c1", "eve", NOW + 125_000)).toBe("opened");
    expect(
      tracker.closeWindow(
        "c1",
        new Set(["ana", "cy", "dee", "eve"]),
        NOW + 131_000,
      ),
    ).toEqual(["dee", "eve"]);
  });

  it("keeps a re-announced joiner at the end of the order", () => {
    const tracker = new VoiceJoinTracker();
    tracker.recordJoin("c1", "ana", NOW);
    tracker.recordJoin("c1", "ben", NOW + 1_000);
    tracker.closeWindow("c1", new Set(["ana", "ben"]), NOW + 6_000);
    tracker.recordJoin("c1", "ana", NOW + VOICE_JOIN_COOLDOWN_MS + 10);
    expect(
      tracker.closeWindow(
        "c1",
        new Set(["ana", "ben"]),
        NOW + VOICE_JOIN_COOLDOWN_MS + 20,
      ),
    ).toEqual(["ben", "ana"]);
  });

  it("holds at most the group maximum, oldest first", () => {
    const tracker = new VoiceJoinTracker();
    const ids = Array.from({ length: VOICE_JOIN_GROUP_MAX + 5 }, (_, i) => {
      return `u${i}`;
    });
    ids.forEach((id, i) => tracker.recordJoin("c1", id, NOW + i));
    const group = tracker.closeWindow("c1", new Set(ids), NOW + 100);
    expect(group).toHaveLength(VOICE_JOIN_GROUP_MAX);
    expect(group[0]).toBe("u0");
  });

  it("drops joiners who left before the window closed", () => {
    const tracker = new VoiceJoinTracker();
    tracker.recordJoin("c1", "ana", NOW);
    tracker.recordJoin("c1", "ben", NOW + 1_000);
    expect(tracker.closeWindow("c1", new Set(["ben"]), NOW + 6_000)).toEqual([
      "ben",
    ]);
    tracker.recordJoin("c2", "cy", NOW);
    expect(tracker.closeWindow("c2", none, NOW + 6_000)).toEqual([]);
  });
});

describe("voiceJoinSettingsSkip: the level table", () => {
  const inFuture = new Date(NOW + 60_000).toISOString();
  const inPast = new Date(NOW - 60_000).toISOString();
  const cases: Array<{
    name: string;
    channel: NotificationSetting | null;
    server: NotificationSetting | null;
    expected: "muted" | "level" | null;
  }> = [
    { name: "no rows at all", channel: null, server: null, expected: null },
    ...(["all", "mentions", "none"] as NotificationLevel[]).flatMap((level) => [
      {
        name: `explicit ${level} on the server`,
        channel: null,
        server: setting("server", { level }),
        expected: level === "all" ? null : "level",
      } as const,
      {
        name: `explicit ${level} on the channel`,
        channel: setting("channel", { level }),
        server: null,
        expected: level === "all" ? null : "level",
      } as const,
    ]),
    {
      name: "channel all overrides server mentions",
      channel: setting("channel", { level: "all" }),
      server: setting("server", { level: "mentions" }),
      expected: null,
    },
    {
      name: "channel mentions overrides server all",
      channel: setting("channel", { level: "mentions" }),
      server: setting("server", { level: "all" }),
      expected: "level",
    },
    {
      name: "channel row without a level falls back to the server's",
      channel: setting("channel", { muted: false }),
      server: setting("server", { level: "none" }),
      expected: "level",
    },
    {
      name: "rows without a level are no explicit level",
      channel: setting("channel"),
      server: setting("server"),
      expected: null,
    },
    {
      name: "muted channel",
      channel: setting("channel", { muted: true }),
      server: null,
      expected: "muted",
    },
    {
      name: "muted server",
      channel: null,
      server: setting("server", { muted: true }),
      expected: "muted",
    },
    {
      name: "mute beats an explicit all",
      channel: setting("channel", { level: "all", muted: true }),
      server: null,
      expected: "muted",
    },
    {
      name: "mute until a time that has not come",
      channel: setting("channel", { muted: true, muted_until: inFuture }),
      server: null,
      expected: "muted",
    },
    {
      name: "mute that ran out",
      channel: setting("channel", { muted: true, muted_until: inPast }),
      server: null,
      expected: null,
    },
    {
      name: "expired mute with an explicit mentions",
      channel: setting("channel", {
        level: "mentions",
        muted: true,
        muted_until: inPast,
      }),
      server: null,
      expected: "level",
    },
  ];

  it.each(cases)("$name", ({ channel, server, expected }) => {
    expect(voiceJoinSettingsSkip(channel, server, NOW)).toBe(expected);
  });
});

describe("decideVoiceJoinPush", () => {
  const joiners = ["ana", "ben"];

  it("pushes a person with no stored level and no reason not to", () => {
    expect(decideVoiceJoinPush(recipient(), joiners, none, NOW)).toEqual({
      deliver: true,
      userIds: ["ana", "ben"],
      count: 2,
    });
  });

  it("names only the first three joiners and counts them all", () => {
    expect(
      decideVoiceJoinPush(recipient(), ["a", "b", "c", "d", "e"], none, NOW),
    ).toEqual({ deliver: true, userIds: ["a", "b", "c"], count: 5 });
  });

  const skips: Array<{
    name: string;
    recipient: VoiceJoinRecipient;
    inChannel?: string[];
    reason: string;
  }> = [
    {
      name: "a joiner never gets their own join",
      recipient: recipient({ userId: "ana" }),
      reason: "joiner",
    },
    {
      name: "someone already in the channel",
      recipient: recipient(),
      inChannel: ["rae", "ana"],
      reason: "in_channel",
    },
    {
      name: "do not disturb",
      recipient: recipient({ dnd: true }),
      reason: "dnd",
    },
    {
      name: "the setting off",
      recipient: recipient({ voiceJoinNotify: false }),
      reason: "setting_off",
    },
    {
      name: "no access to the channel",
      recipient: recipient({ canSee: false }),
      reason: "no_access",
    },
    {
      name: "a muted channel",
      recipient: recipient({ channel: setting("channel", { muted: true }) }),
      reason: "muted",
    },
    {
      name: "an explicit Mentions on the server",
      recipient: recipient({
        server: setting("server", { level: "mentions" }),
      }),
      reason: "level",
    },
    {
      name: "an explicit Nothing on the channel",
      recipient: recipient({ channel: setting("channel", { level: "none" }) }),
      reason: "level",
    },
    {
      name: "every joiner blocked either way",
      recipient: recipient({ blockedJoinerIds: new Set(["ana", "ben"]) }),
      reason: "blocked",
    },
  ];

  it.each(skips)("skips $name", ({ recipient: who, inChannel, reason }) => {
    expect(
      decideVoiceJoinPush(who, joiners, new Set(inChannel ?? []), NOW),
    ).toEqual({ deliver: false, reason });
  });

  it("drops blocked joiners per recipient and counts the rest", () => {
    const decision = decideVoiceJoinPush(
      recipient({ blockedJoinerIds: new Set(["ana"]) }),
      ["ana", "ben", "cy", "dee", "eve"],
      none,
      NOW,
    );
    expect(decision).toEqual({
      deliver: true,
      userIds: ["ben", "cy", "dee"],
      count: 4,
    });
  });

  it("lets a person with an explicit all through a server default", () => {
    expect(
      decideVoiceJoinPush(
        recipient({
          channel: setting("channel", { level: "all" }),
          server: setting("server", { level: "none" }),
        }),
        joiners,
        none,
        NOW,
      ).deliver,
    ).toBe(true);
  });
});

describe("planVoiceJoinPushes", () => {
  it("plans each eligible recipient with their own joiners", () => {
    const plan = planVoiceJoinPushes(
      [
        recipient({ userId: "rae" }),
        recipient({ userId: "sol", blockedJoinerIds: new Set(["ana"]) }),
        recipient({ userId: "tia", blockedJoinerIds: new Set(["ana", "ben"]) }),
        recipient({ userId: "uma", dnd: true }),
        recipient({ userId: "ana" }),
        recipient({ userId: "vic" }),
      ],
      ["ana", "ben"],
      new Set(["vic", "ana", "ben"]),
      NOW,
    );
    expect(plan).toEqual([
      { recipientId: "rae", userIds: ["ana", "ben"], count: 2 },
      { recipientId: "sol", userIds: ["ben"], count: 1 },
    ]);
  });

  it("plans nothing for an empty group", () => {
    expect(planVoiceJoinPushes([recipient()], [], none, NOW)).toEqual([]);
  });
});

describe("voiceJoinPushEnabled", () => {
  it.each([
    ["1", true],
    ["true", true],
    [" TRUE ", true],
    [undefined, false],
    ["", false],
    ["0", false],
    ["false", false],
    ["yes", false],
    ["2", false],
  ])("%j is %s", (value, expected) => {
    expect(voiceJoinPushEnabled(value)).toBe(expected);
  });
});

describe("copy", () => {
  it.each([
    [["Ana"], 1, "Ana joined"],
    [["Ana", "Ben"], 2, "Ana and Ben joined"],
    [["Ana", "Ben", "Cy"], 3, "Ana and 2 others joined"],
    [["Ana", "Ben", "Cy"], 5, "Ana and 4 others joined"],
    [["Ana"], 2, "Ana joined"],
    [["Ana", "Ben"], 1, "Ana and Ben joined"],
    [[], 1, "Someone joined"],
    [["A".repeat(25)], 1, `${"A".repeat(20)}… joined`],
  ])("title %j (%i) is %s", (names, count, title) => {
    expect(voiceJoinTitle(names, count)).toBe(title);
  });

  it("never says 1 others", () => {
    for (let count = 1; count < 30; count++) {
      const title = voiceJoinTitle(["Ana", "Ben", "Cy"].slice(0, 3), count);
      expect(title).not.toMatch(/\b1 others\b/);
    }
  });

  it("puts the channel and the server in the text", () => {
    expect(voiceJoinText("Lounge", "Ralph HQ")).toBe("Lounge · Ralph HQ");
  });
});
