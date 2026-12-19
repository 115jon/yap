// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";

import {
  clearLastJoinedVoiceChannelsForTests,
  rememberJoinedVoiceChannel,
  selectStandbyChannelIds,
  type OccupiedVoiceStandbyInput,
} from "@/lib/voice/voice-standby-targets";

const USER = { id: "me", username: "me" };

function people(count: number, connected = true) {
  return Array.from({ length: count }, (_, index) => ({
    user_id: `other-${index}`,
    connected,
  }));
}

function input(
  states: Record<string, ReturnType<typeof people>>,
  overrides: Partial<OccupiedVoiceStandbyInput> = {},
): OccupiedVoiceStandbyInput {
  return {
    serverId: "server",
    joinedChannelId: null,
    activeChannelId: "text",
    channels: Object.keys(states).map((id) => ({
      id,
      server_id: "server",
      channel_type: "voice",
    })),
    voiceChannelStates: states,
    user: USER,
    ...overrides,
  };
}

describe("selectStandbyChannelIds", () => {
  beforeEach(() => {
    localStorage.clear();
    clearLastJoinedVoiceChannelsForTests();
  });

  it("warms the channel with the most people", () => {
    expect(
      selectStandbyChannelIds(
        input({ a: people(1), b: people(3), c: people(2) }),
      ),
    ).toEqual(["b"]);
  });

  it("does not count people who are no longer connected", () => {
    const states = {
      a: [...people(2), ...people(2, false)],
      b: people(3),
    };
    expect(selectStandbyChannelIds(input(states))).toEqual(["b"]);
  });

  it("does not count the account itself", () => {
    const states = {
      a: [...people(2), { user_id: "me", connected: true }],
      b: people(3),
    };
    expect(selectStandbyChannelIds(input(states))).toEqual(["b"]);
  });

  it("keeps the id order when channels are equally busy", () => {
    expect(
      selectStandbyChannelIds(
        input({ c: people(2), a: people(2), b: people(2) }),
      ),
    ).toEqual(["a"]);
  });

  it("lets the open channel win over a busier one", () => {
    expect(
      selectStandbyChannelIds(
        input({ a: people(5), b: people(1) }, { activeChannelId: "b" }),
      ),
    ).toEqual(["b"]);
  });

  it("lets the pointed-at channel win over a busier one", () => {
    const states = { a: people(5), b: people(1), c: people(2) };
    expect(
      selectStandbyChannelIds(input(states), {
        userId: "me",
        serverId: "server",
        channelId: "b",
      }),
    ).toEqual(["b"]);
  });

  it("lets the last joined channel win over a busier one", () => {
    rememberJoinedVoiceChannel("me", "server", "c");
    expect(
      selectStandbyChannelIds(
        input({ a: people(5), b: people(4), c: people(1) }),
      ),
    ).toEqual(["c"]);
  });

  it("ranks the pointed-at channel above the last joined one", () => {
    rememberJoinedVoiceChannel("me", "server", "c");
    expect(
      selectStandbyChannelIds(
        input({ a: people(5), b: people(1), c: people(3) }),
        {
          userId: "me",
          serverId: "server",
          channelId: "b",
        },
      ),
    ).toEqual(["b"]);
  });
});
