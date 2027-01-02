import { describe, expect, it } from "vitest";
import {
  chatReducer,
  initialState,
  type VoiceChannelMemberDelta,
  type VoiceChannelMember,
} from "./chat-reducer";
import type { Message } from "./types";

const message = (id: string, created_at: string): Message =>
  ({
    id,
    channel_id: "channel-1",
    author_id: "user-1",
    content: id,
    created_at,
    author: {
      id: "user-1",
      username: "user",
      display_name: "User",
      avatar_url: null,
    },
    attachments: [],
    reactions: [],
    embeds: [],
    is_pinned: false,
  }) as Message;

describe("chatReducer message snapshots", () => {
  it("updates a shared page once and keeps matching presence snapshots stable", () => {
    const messages = [message("m", "2026-07-16T00:00:00.000Z")];
    const state = {
      ...initialState,
      activeChannelId: "channel-1",
      messages,
      messagesByChannelId: { "channel-1": messages },
    };
    const first = chatReducer(state, {
      type: "SET_PRESENCE_USERS",
      users: [
        { userId: "user-1", status: "idle", platforms: ["mobile", "web"] },
      ],
    });
    expect(first.messages).toBe(first.messagesByChannelId["channel-1"]);
    expect(first.messages[0]?.author?.status).toBe("idle");
    expect(messages[0]?.author?.status).toBeUndefined();
    const same = chatReducer(first, {
      type: "SET_PRESENCE_USERS",
      users: [
        { userId: "user-1", status: "idle", platforms: ["mobile", "web"] },
      ],
    });
    expect(same.messages).toBe(first.messages);
    expect(same.messagesByChannelId).toBe(first.messagesByChannelId);
    const changed = chatReducer(same, {
      type: "SET_PRESENCE_USERS",
      users: [
        { userId: "user-1", status: "idle", platforms: ["web", "mobile"] },
      ],
    });
    expect(changed.messages[0]?.author?.presence_platforms).toEqual([
      "web",
      "mobile",
    ]);
  });

  it("preserves separate cached edits and distinguishes omitted and cleared status", () => {
    const original = message("m", "2026-07-16T00:00:00.000Z");
    const author = {
      id: "user-1",
      username: "one",
      status: "online" as const,
      custom_status: "busy",
    };
    const visible = { ...original, author };
    const cached = { ...visible, content: "edit" };
    const state = {
      ...initialState,
      activeChannelId: "channel-1",
      messages: [visible],
      messagesByChannelId: { "channel-1": [cached] },
    };
    const next = chatReducer(state, {
      type: "SET_PRESENCE_USERS",
      users: [{ userId: "user-1", status: "online" }],
    });
    expect(next.messages[0]?.author).toMatchObject({
      custom_status: "busy",
      presence_platforms: [],
    });
    expect(next.messagesByChannelId["channel-1"]?.[0]?.content).toBe("edit");
    const cleared = chatReducer(next, {
      type: "SET_PRESENCE_USERS",
      users: [{ userId: "user-1", status: "online", customStatus: null }],
    });
    expect(cleared.messages[0]?.author?.custom_status).toBeNull();
    expect(
      cleared.messagesByChannelId["channel-1"]?.[0]?.author?.custom_status,
    ).toBeNull();
  });

  it("preserves live messages received during a REST history request", () => {
    const live = message("live", "2026-07-16T00:00:02.000Z");
    const state = chatReducer(
      { ...initialState, activeChannelId: "channel-1" },
      { type: "APPEND_MESSAGE", message: live },
    );

    const next = chatReducer(state, {
      type: "SET_MESSAGES",
      channelId: "channel-1",
      messages: [message("history", "2026-07-16T00:00:01.000Z")],
      hasMoreBefore: false,
      hasMoreAfter: false,
      preserveMessagesFrom: [],
    });

    expect(next.messages.map((item) => item.id)).toEqual(["history", "live"]);
  });

  it("preserves updates to messages that changed during the request", () => {
    const original = message("same", "2026-07-16T00:00:01.000Z");
    const state = chatReducer(
      { ...initialState, activeChannelId: "channel-1" },
      { type: "APPEND_MESSAGE", message: original },
    );
    const updated = { ...original, content: "edited" };
    const updatedState = chatReducer(state, {
      type: "UPDATE_MESSAGE",
      id: original.id,
      content: updated.content,
    });

    const next = chatReducer(updatedState, {
      type: "SET_MESSAGES",
      channelId: "channel-1",
      messages: [original],
      hasMoreBefore: false,
      hasMoreAfter: false,
      preserveMessagesFrom: [original],
    });

    expect(next.messages[0]?.content).toBe("edited");
  });

  it("applies a delayed edit without rolling back a newer preview in chat or pins", () => {
    const row = {
      ...message("original", "2026-07-16T00:00:01.000Z"),
      content_revision: 1,
      is_pinned: true,
    };
    const preview = {
      id: "p",
      url: "https://example.org",
      type: "link" as const,
      fields: [],
    };
    const state = chatReducer(
      { ...initialState, activeChannelId: row.channel_id },
      { type: "APPEND_MESSAGE", message: row },
    );
    const pinned = chatReducer(state, {
      type: "SET_PINNED_MESSAGES",
      channelId: row.channel_id,
      messages: [row],
    });
    const patch = { type: "UPDATE_MESSAGE", id: row.id } as const;
    const withPreview = chatReducer(pinned, {
      ...patch,
      content_revision: 3,
      embeds: [preview],
    });
    expect(withPreview.messages[0]?.content_revision).toBe(1);

    const edited = chatReducer(withPreview, {
      ...patch,
      content_revision: 2,
      content: "edited",
      updated_at: "2026-07-16T00:00:02.000Z",
      embeds: [],
    });
    for (const rows of [
      edited.messages,
      edited.pinnedMessages,
      edited.messagesByChannelId[row.channel_id],
      edited.pinnedMessagesByChannelId[row.channel_id],
    ]) {
      expect(rows?.[0]).toMatchObject({
        content: "edited",
        content_revision: 2,
        updated_at: "2026-07-16T00:00:02.000Z",
        embeds: [preview],
      });
    }
  });

  it("accepts a delayed text-only edit after preview removal and keeps older previews out", () => {
    const row = message("before", "2026-07-16T00:00:01.000Z");
    const patch = { type: "UPDATE_MESSAGE", id: row.id } as const;
    const preview = {
      id: "p",
      url: "https://example.org",
      type: "link" as const,
      fields: [],
    };
    let state = chatReducer(
      { ...initialState, activeChannelId: row.channel_id },
      { type: "APPEND_MESSAGE", message: row },
    );
    state = chatReducer(state, {
      ...patch,
      content_revision: 5,
      embeds: [preview],
    });
    state = chatReducer(state, { ...patch, embeds: [] });
    expect(state.messages[0]?.embeds).toEqual([]);
    state = chatReducer(state, {
      ...patch,
      content_revision: 4,
      embeds: [preview],
    });
    state = chatReducer(state, {
      ...patch,
      content_revision: 4,
      content: "after",
    });
    expect(state.messages[0]).toMatchObject({
      content: "after",
      content_revision: 4,
      embeds: [],
    });
    state = chatReducer(state, {
      ...patch,
      content_revision: 6,
      embeds: [preview],
    });
    expect(state.messages[0]?.embeds).toEqual([preview]);
  });

  it("ignores an older embed revision", () => {
    const original = {
      ...message("same", "2026-07-16T00:00:01.000Z"),
      content_revision: 2,
    };
    const state = chatReducer(
      { ...initialState, activeChannelId: "channel-1" },
      { type: "APPEND_MESSAGE", message: original },
    );

    const next = chatReducer(state, {
      type: "UPDATE_MESSAGE",
      id: original.id,
      content_revision: 1,
      embeds: [{ url: "https://old.example" } as import("./types").EmbedInfo],
    });

    expect(next.messages[0]?.embeds).toEqual([]);
    expect(next.messages[0]?.content_revision).toBe(2);
  });

  it("ignores duplicate notification IDs before changing unread state", () => {
    const notification = {
      id: "notification-1",
      type: "mention" as const,
      channel_id: "channel-1",
      server_id: "server-1",
      message_id: "message-1",
      from_user: { id: "user-2", username: "user-2" },
      content: "hello",
      is_read: false,
      created_at: "2026-07-16T00:00:01.000Z",
    };
    const once = chatReducer(initialState, {
      type: "ADD_NOTIFICATION",
      notification,
    });
    const twice = chatReducer(once, {
      type: "ADD_NOTIFICATION",
      notification,
    });

    expect(twice.notifications).toEqual(once.notifications);
    expect(twice.unreadNotificationCount).toBe(once.unreadNotificationCount);
  });

  it("marks cached channels stale without removing live messages", () => {
    const cached = message("cached", "2026-07-16T00:00:01.000Z");
    const state = {
      ...initialState,
      messagesByChannelId: { "channel-1": [cached], "channel-2": [] },
      messagesLoadedByChannelId: { "channel-1": true, "channel-2": true },
    };

    const next = chatReducer(state, { type: "MARK_MESSAGE_CACHES_STALE" });

    expect(next.messagesByChannelId["channel-1"]).toEqual([cached]);
    expect(next.messagesLoadedByChannelId).toEqual({
      "channel-1": false,
      "channel-2": false,
    });
  });
});

describe("chatReducer speaking sources", () => {
  it("aggregates speaking users without allowing one session to clear another", () => {
    const first = chatReducer(initialState, {
      type: "SET_SPEAKING_USERS",
      sourceId: "voice-session-a",
      speakingUsers: { alice: true },
    });
    const both = chatReducer(first, {
      type: "SET_SPEAKING_USERS",
      sourceId: "voice-session-b",
      speakingUsers: { bob: true },
    });

    const cleared = chatReducer(both, {
      type: "CLEAR_SPEAKING_USERS",
      sourceId: "voice-session-a",
    });

    expect(cleared.speakingUsers).toEqual({ bob: true });
  });
});

describe("chatReducer voice channel profiles", () => {
  const fullMember: VoiceChannelMember = {
    user_id: "user-1",
    name: "Alice",
    username: "alice",
    display_name: "Alice Display",
    avatar_url: "https://example.com/alice.png",
    avatar_display: "frame:alice",
    display_name_style: null,
    self_mute: false,
    self_deaf: false,
    self_video: false,
    self_stream: false,
  };

  it("preserves cached profile fields when a compact SET snapshot arrives", () => {
    const state = chatReducer(initialState, {
      type: "UPDATE_VOICE_CHANNEL_STATE",
      channelId: "voice-1",
      members: [fullMember],
      startedAt: null,
    });

    const compactMember: VoiceChannelMemberDelta = {
      user_id: fullMember.user_id,
      self_mute: true,
      self_deaf: false,
      self_video: false,
      self_stream: false,
    };
    const next = chatReducer(state, {
      type: "SET_VOICE_CHANNEL_STATES",
      states: { "voice-1": [compactMember] },
      startedAt: { "voice-1": 123 },
    });

    expect(next.voiceChannelStates["voice-1"]?.[0]).toEqual(
      expect.objectContaining({
        user_id: "user-1",
        name: "Alice Display",
        username: "alice",
        display_name: "Alice Display",
        avatar_url: "https://example.com/alice.png",
        avatar_display: "frame:alice",
        self_mute: true,
      }),
    );
  });

  it("preserves cached profile fields when a compact member delta arrives", () => {
    const state = chatReducer(initialState, {
      type: "UPDATE_VOICE_CHANNEL_STATE",
      channelId: "voice-1",
      members: [fullMember],
      startedAt: null,
    });

    const compactMember: VoiceChannelMemberDelta = {
      user_id: fullMember.user_id,
      self_mute: true,
      self_deaf: false,
      self_video: false,
      self_stream: false,
    };
    const next = chatReducer(state, {
      type: "UPDATE_VOICE_CHANNEL_STATE",
      channelId: "voice-1",
      members: [compactMember],
      startedAt: null,
    });

    const member = next.voiceChannelStates["voice-1"]?.[0];
    expect(member).toEqual({
      user_id: "user-1",
      name: "Alice Display",
      username: "alice",
      display_name: "Alice Display",
      avatar_url: "https://example.com/alice.png",
      avatar_display: "frame:alice",
      self_mute: true,
      display_name_style: null,
      self_deaf: false,
      self_video: false,
      self_stream: false,
    });
  });

  it("applies explicit null profile updates to cached voice members", () => {
    const state = chatReducer(initialState, {
      type: "UPDATE_VOICE_CHANNEL_STATE",
      channelId: "voice-1",
      members: [fullMember],
      startedAt: null,
    });

    const next = chatReducer(state, {
      type: "UPDATE_MEMBER_PROFILE",
      userId: fullMember.user_id,
      username: "alice-updated",
      display_name: null,
      avatar_url: null,
      avatar_display: null,
    });

    expect(next.voiceChannelStates["voice-1"]?.[0]).toEqual(
      expect.objectContaining({
        name: "alice-updated",
        username: "alice-updated",
        display_name: null,
        avatar_url: null,
        avatar_display: null,
      }),
    );
  });

  it("uses an authoritative replacement profile over stale cached member data", () => {
    const next = chatReducer(
      {
        ...initialState,
        members: [
          {
            user: {
              id: fullMember.user_id,
              username: "stale-user",
              display_name: "Stale Display",
              avatar_url: "https://example.com/stale.png",
              avatar_display: "frame:stale",
              display_name_style: "stale-style",
            },
            roles: [],
          },
        ],
      },
      {
        type: "SET_VOICE_CHANNEL_STATES",
        states: {
          "voice-1": [
            {
              ...fullMember,
              name: "Fresh Name",
              username: "fresh-user",
              display_name: "Fresh Display",
              avatar_url: "https://example.com/fresh.png",
              avatar_display: "frame:fresh",
              display_name_style: "fresh-style",
            },
          ],
        },
        startedAt: {},
      },
    );

    expect(next.voiceChannelStates["voice-1"]?.[0]).toEqual(
      expect.objectContaining({
        name: "Fresh Display",
        username: "fresh-user",
        display_name: "Fresh Display",
        avatar_url: "https://example.com/fresh.png",
        avatar_display: "frame:fresh",
        display_name_style: "fresh-style",
      }),
    );
  });

  it("keeps authoritative null profile fields ahead of stale relationship data", () => {
    const next = chatReducer(
      {
        ...initialState,
        relationships: [
          {
            user: {
              id: fullMember.user_id,
              username: "stale-user",
              display_name: "Stale Display",
              avatar_url: "https://example.com/stale.png",
              avatar_display: "frame:stale",
              display_name_style: "stale-style",
            },
            type: 1,
            created_at: "2026-07-19T00:00:00Z",
          },
        ],
      },
      {
        type: "SET_VOICE_CHANNEL_STATES",
        states: {
          "voice-1": [
            {
              ...fullMember,
              name: "Fresh Name",
              username: "fresh-user",
              display_name: null,
              avatar_url: null,
              avatar_display: null,
              display_name_style: null,
            },
          ],
        },
        startedAt: {},
      },
    );

    expect(next.voiceChannelStates["voice-1"]?.[0]).toEqual(
      expect.objectContaining({
        name: "fresh-user",
        username: "fresh-user",
        display_name: null,
        avatar_url: null,
        avatar_display: null,
        display_name_style: null,
      }),
    );
  });
});

describe("chatReducer scroll positions", () => {
  it("returns the same state when the saved message id did not change", () => {
    const state = chatReducer(initialState, {
      type: "SET_SCROLL_POSITION",
      channelId: "channel-1",
      messageId: "msg-1",
    });

    const next = chatReducer(state, {
      type: "SET_SCROLL_POSITION",
      channelId: "channel-1",
      messageId: "msg-1",
    });

    expect(next).toBe(state);
  });

  it("updates when the saved message id changes", () => {
    const state = chatReducer(initialState, {
      type: "SET_SCROLL_POSITION",
      channelId: "channel-1",
      messageId: "msg-1",
    });

    const next = chatReducer(state, {
      type: "SET_SCROLL_POSITION",
      channelId: "channel-1",
      messageId: "msg-2",
    });

    expect(next).not.toBe(state);
    expect(next.scrollPositions["channel-1"]).toBe("msg-2");
  });

  it("keeps how much of the message is cut off for as long as it is the place", () => {
    const at = (
      state: typeof initialState,
      messageId: string,
      offset?: number,
    ) =>
      chatReducer(state, {
        type: "SET_SCROLL_POSITION",
        channelId: "channel-1",
        messageId,
        offset,
      });
    const state = at(initialState, "msg-1", 80);
    expect(state.scrollOffsets).toEqual({ "channel-1": 80 });
    expect(at(state, "msg-1", 80)).toBe(state);
    expect(at(state, "msg-1", 90).scrollOffsets).toEqual({ "channel-1": 90 });
    expect(at(state, "msg-1", 0).scrollOffsets).toEqual({ "channel-1": 0 });
    for (const next of [at(state, "msg-1"), at(state, "BOTTOM")]) {
      expect(next.scrollOffsets).toEqual({});
    }
  });
});
