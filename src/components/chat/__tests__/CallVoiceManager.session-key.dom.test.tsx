// @vitest-environment jsdom

import { act, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const lifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
const voice = vi.hoisted(() => ({
  toggleCamera: undefined as unknown as () => Promise<boolean>,
}));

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
      cameraReady: true,
      isCameraActive: false,
      toggleCamera: voice.toggleCamera,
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
import { getCallVideoJoin, requestCallVideoJoin } from "../call-video-join";

beforeEach(() => {
  lifecycle.mounts = 0;
  lifecycle.unmounts = 0;
  voice.toggleCamera = vi.fn().mockResolvedValue(true);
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

it("keeps the video intent until the camera toggle actually starts", async () => {
  useCallStore.setState({
    status: "active",
    callId: "call-1",
    voiceRoomId: "dm-call-room",
    channelId: "channel-1",
    startedAt: 1_000,
    hasJoinedSFU: true,
  });
  const intent = requestCallVideoJoin("channel-1");
  expect(intent).toBeDefined();
  // The session ignores the first toggle: its first capture is still running.
  const ignored = vi.fn().mockResolvedValue(false);
  voice.toggleCamera = ignored;
  const view = render(<CallVoiceManager />);
  await act(async () => {});
  expect(ignored).toHaveBeenCalledOnce();
  expect(getCallVideoJoin()).toBe(intent);

  const started = vi.fn().mockResolvedValue(true);
  voice.toggleCamera = started;
  view.rerender(<CallVoiceManager />);
  await act(async () => {});
  expect(started).toHaveBeenCalledOnce();
  expect(getCallVideoJoin()).toBeUndefined();
});
