// @vitest-environment jsdom

import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";

const voice = vi.hoisted(() => ({
  isCameraActive: false,
  toggleCamera: undefined as unknown as () => Promise<boolean>,
}));

vi.mock("@/hooks/useVoiceChannel", () => ({
  useVoiceChannel: () => ({
    joined: true,
    voiceSessionId: "session-1",
    roomSlug: "dm-call-room",
    sfu: null,
    cameraReady: true,
    isCameraActive: voice.isCameraActive,
    toggleCamera: voice.toggleCamera,
  }),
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
import {
  getCallVideoJoin,
  requestCallVideoJoin,
} from "@/components/chat/call-video-join";
import { useCallStore } from "@/stores/useCallStore";

function startCall(callId: string) {
  useCallStore.setState({
    status: "active",
    callId,
    voiceRoomId: "dm-call-room",
    channelId: "channel-1",
    startedAt: 1_000,
    hasJoinedSFU: true,
  });
}

beforeEach(() => {
  getCallVideoJoin()?.cancel();
  useCallStore.getState().endCall("test");
  voice.isCameraActive = false;
});

it("keeps a camera the user turned off after a video join off", async () => {
  startCall("call-1");
  expect(requestCallVideoJoin("channel-1")).toBeDefined();
  const first = vi.fn().mockResolvedValue(true);
  voice.toggleCamera = first;
  const view = render(createElement(CallVoiceManager));
  await act(async () => {});
  expect(first).toHaveBeenCalledOnce();
  expect(getCallVideoJoin()).toBeUndefined();

  // The camera is on; the real hook hands out a new toggleCamera identity.
  const whileOn = vi.fn().mockResolvedValue(true);
  voice.isCameraActive = true;
  voice.toggleCamera = whileOn;
  view.rerender(createElement(CallVoiceManager));
  await act(async () => {});
  expect(whileOn).not.toHaveBeenCalled();

  // The user turns the camera off.
  const afterOff = vi.fn().mockResolvedValue(true);
  voice.isCameraActive = false;
  voice.toggleCamera = afterOff;
  view.rerender(createElement(CallVoiceManager));
  await act(async () => {});
  expect(afterOff).not.toHaveBeenCalled();
});

it("never starts the camera for an intent cancelled by its call", async () => {
  startCall("call-2");
  const intent = requestCallVideoJoin("channel-1");
  expect(intent).toBeDefined();
  // First capture still running: the toggle is ignored, the intent kept.
  const ignored = vi.fn().mockResolvedValue(false);
  voice.toggleCamera = ignored;
  const view = render(createElement(CallVoiceManager));
  await act(async () => {});
  expect(ignored).toHaveBeenCalledOnce();
  expect(getCallVideoJoin()).toBe(intent);

  intent?.cancel();
  expect(getCallVideoJoin()).toBeUndefined();

  const later = vi.fn().mockResolvedValue(true);
  voice.toggleCamera = later;
  view.rerender(createElement(CallVoiceManager));
  await act(async () => {});
  expect(later).not.toHaveBeenCalled();
});

it("never starts the camera once accepting the call moves startedAt", async () => {
  startCall("call-3");
  expect(requestCallVideoJoin("channel-1")).toBeDefined();
  const ignored = vi.fn().mockResolvedValue(false);
  voice.toggleCamera = ignored;
  const view = render(createElement(CallVoiceManager));
  await act(async () => {});
  expect(ignored).toHaveBeenCalledOnce();

  act(() => {
    useCallStore.setState({ startedAt: 2_000 });
  });
  expect(getCallVideoJoin()).toBeUndefined();

  const later = vi.fn().mockResolvedValue(true);
  voice.toggleCamera = later;
  view.rerender(createElement(CallVoiceManager));
  await act(async () => {});
  expect(later).not.toHaveBeenCalled();
});

it("spends the intent when the camera toggle rejects", async () => {
  startCall("call-4");
  expect(requestCallVideoJoin("channel-1")).toBeDefined();
  const rejected = vi.fn().mockRejectedValue(new Error("camera denied"));
  voice.toggleCamera = rejected;
  const view = render(createElement(CallVoiceManager));
  await act(async () => {});
  expect(rejected).toHaveBeenCalledOnce();
  expect(getCallVideoJoin()).toBeUndefined();

  const retry = vi.fn().mockResolvedValue(true);
  voice.toggleCamera = retry;
  view.rerender(createElement(CallVoiceManager));
  await act(async () => {});
  expect(retry).not.toHaveBeenCalled();
});
