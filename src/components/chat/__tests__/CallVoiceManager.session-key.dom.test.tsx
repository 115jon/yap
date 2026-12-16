// @vitest-environment jsdom

import { act, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const lifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));

vi.mock("@/hooks/useVoiceChannel", () => ({
  useVoiceChannel: () => {
    useEffect(() => {
      lifecycle.mounts += 1;
      return () => {
        lifecycle.unmounts += 1;
      };
    }, []);
    return {
      joined: true,
      voiceSessionId: "session-1",
      roomSlug: "dm-call-room",
      sfu: null,
      cameraReady: false,
      isCameraActive: false,
      toggleCamera: vi.fn(),
    };
  },
}));
vi.mock("@/stores/useCallVoiceStore", () => ({
  useCallVoiceStore: {
    getState: () => ({ reset: vi.fn(), update: vi.fn() }),
  },
}));
vi.mock("@/components/chat/VoiceMediaManager", () => ({
  VoiceMediaManager: () => null,
}));

import { CallVoiceManager } from "@/components/chat/CallVoiceManager";
import { useCallStore } from "@/stores/useCallStore";

beforeEach(() => {
  lifecycle.mounts = 0;
  lifecycle.unmounts = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  act(() => useCallStore.getState().endCall("test"));
});

it("keeps a live call's voice session when an accepted ring rewrites startedAt", () => {
  // A cold rejoin: the call is active, has no id, and the user joins the SFU.
  useCallStore.setState({
    status: "active",
    callId: null,
    voiceRoomId: "dm-call-room",
    channelId: "channel-1",
    startedAt: 1_000,
    hasJoinedSFU: false,
  });
  render(<CallVoiceManager />);
  act(() => useCallStore.getState().joinSFU());
  expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });

  vi.setSystemTime(5_000);
  act(() => useCallStore.getState().acceptCall());

  expect(useCallStore.getState().startedAt).toBe(5_000);
  expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
});

it("starts a fresh session when the user leaves the call and joins again", () => {
  useCallStore.setState({
    status: "active",
    callId: null,
    voiceRoomId: "dm-call-room",
    channelId: "channel-1",
    startedAt: 1_000,
    hasJoinedSFU: true,
  });
  render(<CallVoiceManager />);
  act(() => useCallStore.getState().leaveCall());
  act(() => useCallStore.getState().joinSFU());

  expect(lifecycle).toEqual({ mounts: 2, unmounts: 1 });
});
