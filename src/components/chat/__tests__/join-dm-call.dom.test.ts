// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCallStore } from "@/stores/useCallStore";
import { sayIncomingCallFirst } from "../incoming-call-first";
import { joinDmCall } from "../join-dm-call";

const mocks = vi.hoisted(() => ({
  steps: [] as string[],
  chat: {
    user: { id: "user-a" },
    gateway: {
      sendCallAccept: (_callId: string) => {},
      leaveOwnRing: () => {},
    },
    voiceChannelStates: {} as Record<
      string,
      { user_id: string; name: string }[]
    >,
  },
}));

vi.mock("@/stores/chat-store", () => ({
  useChatStore: { getState: () => mocks.chat },
}));
vi.mock("@/lib/sounds", () => ({ resumeSoundContext: () => {} }));
vi.mock("@/lib/voice/prewarm-audio-context", () => ({
  prewarmAudioContext: () => mocks.steps.push("audio"),
}));
vi.mock("../incoming-call-first", () => ({ sayIncomingCallFirst: vi.fn() }));

const callOfB = {
  channelId: "dm-b",
  voiceRoomId: "room-b",
  recipient: { id: "user-b", username: "from-the-chat" },
};
const calls = () => useCallStore.getState();
const leave = () => mocks.steps.push("leave");

function inACallWith(peer: string) {
  calls().joinRunningCall({
    remoteUser: { id: `user-${peer}`, username: peer },
    channelId: `dm-${peer}`,
    voiceRoomId: `room-${peer}`,
    joinedAt: 1,
  });
}
const ringFrom = (peer: string) =>
  calls().setIncomingCall({
    callId: `ring-${peer}`,
    remoteUser: { id: `user-${peer}`, username: peer },
    channelId: `dm-${peer}`,
    voiceRoomId: `room-${peer}`,
  });

beforeEach(() => {
  mocks.steps.length = 0;
  vi.mocked(sayIncomingCallFirst).mockClear();
  mocks.chat.voiceChannelStates = {
    "dm-b": [
      { user_id: "user-a", name: "a" },
      { user_id: "user-b", name: "from-the-call" },
    ],
  };
  mocks.chat.gateway = {
    sendCallAccept: (callId) => mocks.steps.push(`accept ${callId}`),
    leaveOwnRing: () => {
      mocks.steps.push("end own ring");
      if (calls().status === "ringing_outgoing") calls().endCall("switched");
    },
  };
  calls().reset();
  window.addEventListener("force-voice-disconnect", leave);
});
afterEach(() => window.removeEventListener("force-voice-disconnect", leave));

it("joins from a running call, with who is in the other one", () => {
  inACallWith("c");

  expect(joinDmCall(callOfB)).toBe(true);

  expect(mocks.steps).toEqual(["audio", "leave", "end own ring"]);
  expect(calls()).toMatchObject({
    status: "active",
    callId: null,
    channelId: "dm-b",
    voiceRoomId: "room-b",
    remoteUser: { id: "user-b", username: "from-the-call" },
    hasJoinedSFU: true,
  });
});

it("shows the chat's person while nobody else is in the call", () => {
  mocks.chat.voiceChannelStates["dm-b"] = [{ user_id: "user-a", name: "a" }];

  expect(joinDmCall(callOfB)).toBe(true);

  expect(calls().remoteUser).toEqual(callOfB.recipient);
});

it("ends an own ring to someone else before it joins", () => {
  calls().setOutgoingCall({
    callId: "ring-out",
    remoteUser: { id: "user-c", username: "c" },
    channelId: "dm-c",
    voiceRoomId: "room-c",
  });
  const channels: (string | null)[] = [];
  const stop = useCallStore.subscribe((call) => channels.push(call.channelId));

  expect(joinDmCall(callOfB)).toBe(true);
  stop();

  expect(channels).toEqual([null, "dm-b"]);
});

it("accepts the ring of the person whose call it is", () => {
  ringFrom("b");
  const ring = calls();

  expect(joinDmCall(callOfB)).toBe(true);

  expect(mocks.steps).toEqual(["audio", "leave", "accept ring-b"]);
  expect(calls()).toEqual(ring);
});

it.each([
  [
    "everyone has left that call",
    () => {
      inACallWith("c");
      mocks.chat.voiceChannelStates["dm-b"] = [];
    },
  ],
  ["it is in that call already", () => inACallWith("b")],
  ["someone else rings", () => ringFrom("c")],
])("does nothing when %s", (_case, happen) => {
  happen();
  const before = calls();

  expect(joinDmCall(callOfB)).toBe(false);

  expect(mocks.steps).toEqual([]);
  expect(calls()).toEqual(before);
  expect(sayIncomingCallFirst).toHaveBeenCalledTimes(
    before.status === "ringing_incoming" ? 1 : 0,
  );
});
