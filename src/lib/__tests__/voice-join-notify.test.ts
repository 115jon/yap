import { describe, expect, it } from "vitest";

import type { VoiceChannelMember } from "@/lib/chat-reducer";
import type { NotificationSetting } from "@/lib/notification-levels";
import {
  closeVoiceJoinCard,
  EMPTY_VOICE_JOIN_STATE,
  planVoiceJoin,
  voiceJoinLevelSuppresses,
  voiceJoinLine1Plain,
  voiceJoinLine2Plain,
  voiceJoinOpenLabel,
  voiceJoinSentence,
  voiceJoinToastId,
  VOICE_JOIN_COOLDOWN_MS,
  type VoiceJoinAction,
  type VoiceJoinContext,
  type VoiceJoinState,
} from "@/lib/voice-join-notify";

const NOW = 1_800_000_000_000;

function member(id: string, name = id): VoiceChannelMember {
  return {
    user_id: id,
    name,
    display_name: name,
    avatar_url: `https://img.test/${id}.png`,
    self_mute: false,
    self_deaf: false,
    self_video: false,
    self_stream: false,
  };
}

const LOUNGE = {
  id: "ch-lounge",
  name: "Lounge",
  serverId: "srv-a",
  serverName: "Ralph HQ",
};

function ctx(overrides: Partial<VoiceJoinContext> = {}): VoiceJoinContext {
  return {
    selfId: "me",
    enabled: true,
    replay: false,
    visible: true,
    ownStatus: "online",
    activeChannelId: "ch-text",
    activeServerId: "srv-a",
    inCall: false,
    blockedIds: new Set(),
    channel: LOUNGE,
    channelSetting: undefined,
    serverSetting: undefined,
    now: NOW,
    ...overrides,
  };
}

function setting(
  target: "server" | "channel",
  patch: Partial<NotificationSetting>,
): NotificationSetting {
  return {
    target_type: target,
    target_id: "x",
    level: null,
    muted: false,
    muted_until: null,
    ...patch,
  };
}

function plan(
  prev: VoiceChannelMember[],
  next: VoiceChannelMember[],
  overrides: Partial<VoiceJoinContext> = {},
  state: VoiceJoinState = EMPTY_VOICE_JOIN_STATE,
  channelId = LOUNGE.id,
) {
  return planVoiceJoin(prev, next, ctx(overrides), state, channelId);
}

function shown(actions: VoiceJoinAction[]) {
  const action = actions[0];
  if (!action || action.kind === "dismiss") throw new Error("no card");
  return action;
}

describe("voice join: when a card shows", () => {
  it("shows for someone joining a channel you can see and are not in", () => {
    const { actions } = plan([], [member("ana", "Ana")]);
    expect(actions).toHaveLength(1);
    const action = shown(actions);
    expect(action.kind).toBe("show");
    expect(action.id).toBe("voice-join:ch-lounge");
    expect(action.people.map((p) => p.name)).toEqual(["Ana"]);
    expect(action.canJoin).toBe(true);
  });

  it("shows nothing for the first snapshot or a reconnect replay", () => {
    const { actions, state } = plan([], [member("ana")], { replay: true });
    expect(actions).toEqual([]);
    expect(state.cards.size).toBe(0);
  });

  it("shows nothing for your own join, and takes a card down when you walk in", () => {
    expect(plan([], [member("me")]).actions).toEqual([]);

    const up = plan([], [member("ana")]).state;
    const joined = plan([member("ana")], [member("ana"), member("me")], {}, up);
    expect(joined.actions).toEqual([
      { kind: "dismiss", id: "voice-join:ch-lounge", channelId: "ch-lounge" },
    ]);
    expect(joined.state.cards.size).toBe(0);
  });

  it("shows nothing for a channel that is on screen", () => {
    expect(
      plan([], [member("ana")], { activeChannelId: LOUNGE.id }).actions,
    ).toEqual([]);
  });

  it("shows nothing for someone you blocked", () => {
    expect(
      plan([], [member("ana")], { blockedIds: new Set(["ana"]) }).actions,
    ).toEqual([]);
  });

  it("names the others when a blocked person joins alongside them", () => {
    const { actions } = plan([], [member("ana", "Ana"), member("bo", "Bo")], {
      blockedIds: new Set(["bo"]),
    });
    expect(shown(actions).people.map((p) => p.name)).toEqual(["Ana"]);
  });

  it("announces the same person once per two minutes in a channel", () => {
    const first = plan([], [member("ana")]);
    expect(first.actions).toHaveLength(1);

    // Ana leaves (card dismissed: nobody left), then comes back at once.
    const left = plan([member("ana")], [], {}, first.state);
    expect(left.actions[0]?.kind).toBe("dismiss");
    const soon = plan([], [member("ana")], { now: NOW + 60_000 }, left.state);
    expect(soon.actions).toEqual([]);

    const after = plan(
      [],
      [member("ana")],
      { now: NOW + VOICE_JOIN_COOLDOWN_MS },
      left.state,
    );
    expect(after.actions).toHaveLength(1);
  });

  it("keeps the cooldown per channel", () => {
    const first = plan([], [member("ana")]);
    const other = plan(
      [],
      [member("ana")],
      { channel: { ...LOUNGE, id: "ch-late", name: "Late night" } },
      first.state,
      "ch-late",
    );
    expect(other.actions).toHaveLength(1);
  });

  it("shows nothing in Do not disturb", () => {
    expect(plan([], [member("ana")], { ownStatus: "dnd" }).actions).toEqual([]);
    expect(
      plan([], [member("ana")], { ownStatus: "idle" }).actions,
    ).toHaveLength(1);
  });

  it("shows nothing when the setting is off", () => {
    expect(plan([], [member("ana")], { enabled: false }).actions).toEqual([]);
  });

  it("shows nothing for a channel we cannot resolve to a voice channel", () => {
    expect(plan([], [member("ana")], { channel: null }).actions).toEqual([]);
  });

  it("shows nothing for a channel whose update is for another one", () => {
    expect(
      plan([], [member("ana")], {}, EMPTY_VOICE_JOIN_STATE, "ch-other").actions,
    ).toEqual([]);
  });

  it("hides Join while you are in a call", () => {
    expect(
      shown(plan([], [member("ana")], { inCall: true }).actions).canJoin,
    ).toBe(false);
  });

  it("is not fooled by members already in the channel", () => {
    expect(plan([member("ana")], [member("ana", "Ana")]).actions).toEqual([]);
  });
});

describe("voice join: hidden tab", () => {
  it("shows no new card while the tab is hidden", () => {
    expect(plan([], [member("ana")], { visible: false }).actions).toEqual([]);
  });

  it("adds no new face to a card that is up while hidden", () => {
    const first = plan([], [member("ana", "Ana")]);
    const hidden = plan(
      [member("ana")],
      [member("ana"), member("ben", "Ben")],
      { visible: false },
      first.state,
    );
    expect(hidden.actions).toEqual([]);
    expect(hidden.state.cards.get("ch-lounge")?.people).toHaveLength(1);
  });

  it("still takes a leaver out of a card, hidden then visible", () => {
    const first = plan([], [member("ana", "Ana"), member("ben", "Ben")]);
    const hiddenLeave = plan(
      [member("ana"), member("ben")],
      [member("ana")],
      { visible: false },
      first.state,
    );
    const update = shown(hiddenLeave.actions);
    expect(update.kind).toBe("update");
    expect(voiceJoinLine1Plain(update.copy.line1)).toBe("Ana joined");
    // Back on screen: the next join builds on the rewritten card.
    const back = plan(
      [member("ana")],
      [member("ana"), member("cy", "Cy")],
      {},
      hiddenLeave.state,
    );
    expect(shown(back.actions).people.map((p) => p.name)).toEqual([
      "Ana",
      "Cy",
    ]);
  });

  it("still closes a card whose last person leaves while hidden", () => {
    const first = plan([], [member("ana", "Ana")]);
    const left = plan([member("ana")], [], { visible: false }, first.state);
    expect(left.actions).toEqual([
      { kind: "dismiss", id: "voice-join:ch-lounge", channelId: "ch-lounge" },
    ]);
    expect(left.state.cards.size).toBe(0);
  });
});

describe("voice join: notification levels", () => {
  it("is silenced by a muted server or a muted channel", () => {
    expect(
      plan([], [member("ana")], {
        serverSetting: setting("server", { muted: true }),
      }).actions,
    ).toEqual([]);
    expect(
      plan([], [member("ana")], {
        channelSetting: setting("channel", { muted: true }),
      }).actions,
    ).toEqual([]);
  });

  it("is not silenced by a mute that ran out", () => {
    expect(
      plan([], [member("ana")], {
        channelSetting: setting("channel", {
          muted: true,
          muted_until: new Date(NOW - 1000).toISOString(),
        }),
      }).actions,
    ).toHaveLength(1);
  });

  it("is silenced by an explicit Only @mentions or Nothing", () => {
    for (const level of ["mentions", "none"] as const) {
      expect(
        plan([], [member("ana")], {
          channelSetting: setting("channel", { level }),
        }).actions,
      ).toEqual([]);
      expect(
        plan([], [member("ana")], {
          serverSetting: setting("server", { level }),
        }).actions,
      ).toEqual([]);
    }
  });

  it("lets the channel's own level override its server's", () => {
    expect(
      plan([], [member("ana")], {
        channelSetting: setting("channel", { level: "all" }),
        serverSetting: setting("server", { level: "mentions" }),
      }).actions,
    ).toHaveLength(1);
    expect(
      plan([], [member("ana")], {
        channelSetting: setting("channel", { level: "none" }),
        serverSetting: setting("server", { level: "all" }),
      }).actions,
    ).toEqual([]);
  });

  it("is not silenced by the default level (no row)", () => {
    expect(plan([], [member("ana")]).actions).toHaveLength(1);
    // A row that only inherits is still the default.
    expect(
      plan([], [member("ana")], {
        serverSetting: setting("server", { level: null }),
      }).actions,
    ).toHaveLength(1);
  });

  it("voiceJoinLevelSuppresses answers directly", () => {
    const base = { channel: undefined, server: undefined, nowMs: NOW };
    expect(voiceJoinLevelSuppresses(base)).toBe(false);
    expect(
      voiceJoinLevelSuppresses({
        ...base,
        server: setting("server", { level: "all" }),
      }),
    ).toBe(false);
    expect(
      voiceJoinLevelSuppresses({
        ...base,
        server: setting("server", { level: "mentions" }),
      }),
    ).toBe(true);
  });
});

describe("voice join: copy", () => {
  it("one person", () => {
    const action = shown(plan([], [member("ana", "Ana")]).actions);
    expect(voiceJoinLine1Plain(action.copy.line1)).toBe("Ana joined");
    expect(action.copy.channel).toBe("Lounge");
    expect(action.copy.server).toBeNull();
    expect(voiceJoinLine2Plain(action.copy)).toBe("Lounge");
  });

  it("two people", () => {
    const action = shown(
      plan([], [member("ana", "Ana"), member("ben", "Ben")]).actions,
    );
    expect(voiceJoinLine1Plain(action.copy.line1)).toBe("Ana and Ben joined");
  });

  it("three or more: never '1 others'", () => {
    expect(voiceJoinSentence(["A", "B", "C"])).toEqual({
      names: ["A"],
      joiner: " and 2 others",
      tail: " joined",
    });
    expect(voiceJoinLine1Plain(voiceJoinSentence(["A", "B", "C", "D"]))).toBe(
      "A and 3 others joined",
    );
    expect(voiceJoinLine1Plain(voiceJoinSentence(["A", "B"]))).not.toMatch(
      /others/,
    );
  });

  it("names the other server only when it is not the one on screen", () => {
    const other = shown(
      plan([], [member("ana", "Ana")], { activeServerId: "srv-b" }).actions,
    );
    expect(other.copy.server).toBe("Ralph HQ");
    expect(voiceJoinLine2Plain(other.copy)).toBe("Lounge · Ralph HQ");
    expect(voiceJoinOpenLabel(other.copy)).toBe(
      "Ana joined Lounge in Ralph HQ",
    );

    const same = shown(plan([], [member("ana", "Ana")]).actions);
    expect(voiceJoinOpenLabel(same.copy)).toBe("Ana joined Lounge");
  });

  it("caps long names at 20 characters plus an ellipsis in plain strings only", () => {
    const long = "Bartholomew Featherstonehaugh";
    const action = shown(
      plan([], [member("a", long), member("b", "xX_Nightcrawler_Supreme_Xx")], {
        activeServerId: "srv-b",
        channel: { ...LOUNGE, name: "Friday night ranked grind forever" },
      }).actions,
    );
    expect(action.copy.line1.names[0]).toBe(long);
    expect(voiceJoinLine1Plain(action.copy.line1)).toBe(
      "Bartholomew Feathers… and xX_Nightcrawler_Supr… joined",
    );
    expect(voiceJoinLine2Plain(action.copy)).toBe(
      "Friday night ranked … · Ralph HQ",
    );
  });

  it("falls back from display name to username to name", () => {
    const action = shown(
      plan(
        [],
        [{ ...member("u1"), display_name: null, username: "ana_u", name: "N" }],
      ).actions,
    );
    expect(action.people[0]?.name).toBe("ana_u");
  });
});

describe("voice join: grouping", () => {
  it("rewrites the card in place under the same id, cumulatively", () => {
    const first = plan([], [member("ana", "Ana")]);
    const second = plan(
      [member("ana")],
      [member("ana"), member("ben", "Ben")],
      { now: NOW + 2000 },
      first.state,
    );
    const action = shown(second.actions);
    expect(action.kind).toBe("update");
    expect(action.id).toBe(shown(first.actions).id);
    expect(action.people.map((p) => p.name)).toEqual(["Ana", "Ben"]);

    const third = plan(
      [member("ana"), member("ben")],
      [member("ana"), member("ben"), member("cy", "Cy"), member("dee", "Dee")],
      { now: NOW + 4000 },
      second.state,
    );
    const group = shown(third.actions);
    expect(group.kind).toBe("update");
    expect(group.people.map((p) => p.name)).toEqual([
      "Ana",
      "Ben",
      "Cy",
      "Dee",
    ]);
    expect(voiceJoinLine1Plain(group.copy.line1)).toBe(
      "Ana and 3 others joined",
    );
    // The face stack is the cap; the count lives in the words.
    expect(group.faces.map((p) => p.name)).toEqual(["Ana", "Ben", "Cy"]);
  });

  it("rewrites without a person who leaves, and keeps the id", () => {
    const first = plan([], [member("ana", "Ana"), member("ben", "Ben")]);
    const left = plan(
      [member("ana"), member("ben")],
      [member("ana")],
      {},
      first.state,
    );
    const action = shown(left.actions);
    expect(action.kind).toBe("update");
    expect(action.id).toBe("voice-join:ch-lounge");
    expect(voiceJoinLine1Plain(action.copy.line1)).toBe("Ana joined");
  });

  it("dismisses at once when nobody named is left", () => {
    const first = plan([], [member("ana", "Ana")]);
    const left = plan([member("ana")], [], {}, first.state);
    expect(left.actions).toEqual([
      { kind: "dismiss", id: "voice-join:ch-lounge", channelId: "ch-lounge" },
    ]);
    expect(left.state.cards.size).toBe(0);
  });

  it("ignores someone leaving who was never named", () => {
    const first = plan([], [member("ana")]);
    const left = plan(
      [member("ana"), member("old")],
      [member("ana")],
      {},
      first.state,
    );
    expect(left.actions).toEqual([]);
  });

  it("keeps a leave rewrite going even when joins are now off", () => {
    const first = plan([], [member("ana", "Ana"), member("ben", "Ben")]);
    const left = plan(
      [member("ana"), member("ben")],
      [member("ana")],
      { enabled: false, ownStatus: "dnd" },
      first.state,
    );
    expect(shown(left.actions).kind).toBe("update");
  });

  it("allows two cards and dismisses the oldest for a third channel", () => {
    let state = EMPTY_VOICE_JOIN_STATE;
    const channels = ["ch-1", "ch-2", "ch-3"].map((id) => ({
      ...LOUNGE,
      id,
      name: id,
    }));
    const outcomes = channels.map((channel) => {
      const result = planVoiceJoin(
        [],
        [member("ana")],
        ctx({ channel, now: NOW }),
        state,
        channel.id,
      );
      state = result.state;
      return result.actions;
    });
    expect(outcomes[0]).toHaveLength(1);
    expect(outcomes[1]).toHaveLength(1);
    expect(outcomes[2].map((a) => [a.kind, a.id])).toEqual([
      ["dismiss", "voice-join:ch-1"],
      ["show", "voice-join:ch-3"],
    ]);
    expect([...state.cards.keys()]).toEqual(["ch-2", "ch-3"]);
  });

  it("does not evict when a card for the channel is updated in place", () => {
    let state = EMPTY_VOICE_JOIN_STATE;
    for (const id of ["ch-1", "ch-2"]) {
      state = planVoiceJoin(
        [],
        [member("ana", "Ana")],
        ctx({ channel: { ...LOUNGE, id, name: id } }),
        state,
        id,
      ).state;
    }
    const update = planVoiceJoin(
      [member("ana")],
      [member("ana"), member("ben")],
      ctx({ channel: { ...LOUNGE, id: "ch-1", name: "ch-1" }, now: NOW + 1 }),
      state,
      "ch-1",
    );
    expect(update.actions.map((a) => a.kind)).toEqual(["update"]);
    expect(update.state.cards.size).toBe(2);
  });

  it("forgets a card that timed out, so the next join shows a new one", () => {
    const first = plan([], [member("ana", "Ana")]);
    const closed = closeVoiceJoinCard(first.state, "ch-lounge");
    expect(closed.cards.size).toBe(0);
    const next = plan(
      [member("ana")],
      [member("ana"), member("ben", "Ben")],
      {},
      closed,
    );
    const action = shown(next.actions);
    expect(action.kind).toBe("show");
    expect(action.people.map((p) => p.name)).toEqual(["Ben"]);
    expect(closeVoiceJoinCard(closed, "ch-lounge")).toBe(closed);
  });

  it("toast id is voice-join:{channelId}", () => {
    expect(voiceJoinToastId("abc")).toBe("voice-join:abc");
  });

  it("leaves the previous state alone", () => {
    const state = EMPTY_VOICE_JOIN_STATE;
    plan([], [member("ana")], {}, state);
    expect(state.cards.size).toBe(0);
    expect(state.announced.size).toBe(0);
  });
});
