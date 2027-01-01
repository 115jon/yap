// @vitest-environment jsdom

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { lazy, Suspense } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { Toaster, toast } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { VoiceActions } from "@/components/voice/types";
import { playRingStop, resumeSoundContext } from "@/lib/sounds";
import { useCallStore } from "@/stores/useCallStore";
import { useCallVoiceStore } from "@/stores/useCallVoiceStore";

const mocks = vi.hoisted(() => {
  const togglePreviewHidden = vi.fn();
  const voiceGrid = vi.fn(() => null);
  const callVoice = {
    sfu: null,
    joined: true,
    connectionState: "connected",
    isCameraActive: false,
    isScreenSharing: true,
    isStreamingAudio: false,
    screenQuality: "720p30",
    currentScreenSource: null,
    hasCamera: true,
    hasMicrophone: true,
    audioBlocked: false,
    gridItems: [
      {
        id: "local-screen-1",
        userId: "user-1",
        name: "You",
        avatar: null,
        avatarDisplay: null,
        stream: null,
        isLocal: true,
        type: "screen" as const,
        isStreaming: true,
        isMuted: false,
        isDeafened: false,
        isSpeaking: false,
      },
    ],
    roomSlug: "dm-call-user-1-user-2",
    voiceSessionId: "session-1",
    streamThumbnails: {},
    watchedStreams: {},
    watchersByStreamer: {},
    focusedId: "local-screen-1",
    isMicOn: true,
    isDeafened: false,
    togglePreviewHidden,
    isPreviewHidden: true,
    handleLeave: vi.fn(),
    toggleMic: vi.fn(),
    toggleDeafen: vi.fn(),
    toggleCamera: vi.fn(),
    toggleScreenShare: vi.fn(),
    onToggleStreamAudio: vi.fn(),
    onToggleWatch: vi.fn(),
    setFocusedId: vi.fn(),
  };

  return {
    callVoice,
    voice: {
      ...callVoice,
      joined: false,
      roomSlug: callVoice.roomSlug,
      connectionState: "connecting",
      currentScreenQuality: callVoice.screenQuality,
      voiceSessionId: null as string | null,
      cameraReady: false,
      toggleCamera: vi.fn(async () => {}),
    },
    currentUser: { id: "user-1" },
    voiceGrid,
    togglePreviewHidden,
    callStore: {
      status: "active",
      callId: "call-1",
      remoteUser: { id: "user-2" },
      channelId: "channel-1",
      hasConnected: true,
      hasJoinedSFU: true,
      voiceRoomId: "dm-call-user-1-user-2",
      joinSFU: vi.fn(),
      endCall: vi.fn(),
    },
    chatState: {
      gateway: null,
      relationships: [],
      user: { id: "user-1" },
      voiceChannelStates: {
        "channel-1": [{ user_id: "user-1" }],
      },
      dmChannels: [
        {
          id: "channel-1",
          recipient: { id: "user-2" },
        },
      ],
    },
  };
});

vi.mock("@/hooks/useVoiceChannel", () => ({
  useVoiceChannel: () => mocks.voice,
}));

vi.mock("@/components/chat/VoiceMediaManager", () => ({
  VoiceMediaManager: () => null,
}));

vi.mock("@/stores/chat-store", () => ({
  useChatStore: Object.assign(
    (selector: (state: typeof mocks.chatState) => unknown) =>
      selector(mocks.chatState),
    { getState: () => mocks.chatState },
  ),
}));

vi.mock("@/stores/useVoiceSettingsStore", () => ({
  useVoiceSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({ getSettings: () => ({ isMuted: false }) }),
}));

vi.mock("@/hooks/useUserResolution", () => ({
  findCachedMember: () => undefined,
  useUserResolution: () => ({
    displayName: "User",
    username: "user",
    avatarUrl: "",
    avatarDisplay: null,
  }),
}));

vi.mock("@/components/voice/VoiceGrid", () => ({
  VoiceGrid: mocks.voiceGrid,
}));

vi.mock("@/components/voice/VoiceControls", () => ({
  VoiceControls: (props: {
    toggleChatHidden: () => void;
    toggleFs: () => void;
  }) => (
    <>
      <button onClick={props.toggleChatHidden}>Hide chat</button>
      <button onClick={props.toggleFs}>Full screen</button>
    </>
  ),
}));

vi.mock("@/components/UnifiedScreenShareModal", () => ({
  UnifiedScreenShareModal: () => null,
}));

vi.mock("@/lib/sounds", () => ({
  playCallEnd: vi.fn(),
  playRingStop: vi.fn(),
  resumeSoundContext: vi.fn(),
}));

vi.mock("@/lib/voice/prewarm-audio-context", () => ({
  disposePrewarmedAudioContext: vi.fn(),
  prewarmAudioContext: vi.fn(),
}));

vi.mock("@/lib/voice/utils", () => ({
  getAvailableStreamQualities: () => [],
}));

vi.mock("@/lib/voice-presence", () => ({
  isVoiceMemberReconnecting: () => false,
}));

import { getCallVideoJoin } from "@/components/chat/call-video-join";
import { DMCallRegion } from "@/components/chat/DMCallRegion";
import { sayIncomingCallFirst } from "@/components/chat/incoming-call-first";
import { DMCallRegionHost } from "@/components/chat/ChatArea";
import { callControlElements } from "@/components/chat/floating/call-controls";

describe("DMCallRegion preview actions", () => {
  beforeEach(() => {
    mocks.voiceGrid.mockClear();
    useCallStore.setState({
      ...mocks.callStore,
      status: "active",
      remoteUser: { id: "user-2", username: "User" },
      joinSFU: useCallStore.getInitialState().joinSFU,
      endCall: useCallStore.getInitialState().endCall,
    });
    useCallVoiceStore.getState().update(mocks.callVoice);
  });

  it("tells floating players where its dock is, until it goes", () => {
    const view = render(<DMCallRegion channelId="channel-1" />);
    const own = () =>
      callControlElements().filter((bar) => view.container.contains(bar));
    expect(own()).toHaveLength(1);
    const [dock] = own();
    view.unmount();
    expect(callControlElements()).not.toContain(dock);
  });

  it.each(["Hide chat", "Full screen"])(
    "%s in one DM's call does not cover the chat of another DM",
    async (name) => {
      const states: Record<string, { user_id: string }[]> =
        mocks.chatState.voiceChannelStates;
      states["channel-2"] = [{ user_id: "user-3" }];
      onTestFinished(() => {
        delete states["channel-2"];
      });
      const host = (channelId: string) => (
        <TooltipProvider>
          <DMCallRegionHost channelId={channelId} />
        </TooltipProvider>
      );
      const view = render(host("channel-1"));
      const shown = () =>
        view.container
          .querySelector("[data-call-region]")
          ?.getAttribute("data-call-region");
      fireEvent.click(await screen.findByRole("button", { name }));
      expect(shown()).not.toBe("inline");

      view.rerender(host("channel-2"));
      expect(screen.getByRole("button", { name: "Join voice" })).toBeVisible();
      expect(shown()).toBe("inline");
    },
  );

  it("forwards the preview state and toggle callback to VoiceGrid", async () => {
    render(<DMCallRegion channelId="channel-1" />);

    await waitFor(() => expect(mocks.voiceGrid).toHaveBeenCalled());

    const props = (
      mocks.voiceGrid.mock.calls[0] as unknown[] | undefined
    )?.[0] as {
      voiceActions?: VoiceActions;
    };
    expect(props.voiceActions?.isPreviewHidden).toBe(true);
    expect(props.voiceActions?.togglePreviewHidden).toBe(
      mocks.togglePreviewHidden,
    );
  });
});

describe("DMCallRegion video joins", () => {
  const channelId = "channel-1";
  const roomSlug = "dm-call-user-1-user-2";

  function ring(callId: string) {
    useCallStore.getState().setIncomingCall({
      callId,
      channelId,
      voiceRoomId: roomSlug,
      remoteUser: { id: "user-2", username: "remote" },
    });
  }

  function renderCall(Region = DMCallRegion) {
    const loaded = Promise.withResolvers<void>();
    const Manager = lazy(async () => {
      await loaded.promise;
      const { CallVoiceManager } = await import("../CallVoiceManager");
      return { default: CallVoiceManager };
    });
    function Call({ showRegion = true }: { showRegion?: boolean }) {
      const active = useCallStore((s) => s.status === "active");
      return (
        <TooltipProvider>
          {showRegion && <Region channelId={channelId} />}
          <Suspense fallback={null}>{active && <Manager />}</Suspense>
        </TooltipProvider>
      );
    }
    return { ...render(<Call />), loaded, Call };
  }

  beforeEach(() => {
    useCallStore.getState().reset();
    useCallVoiceStore.getState().reset();
    mocks.chatState.voiceChannelStates[channelId] = [{ user_id: "user-1" }];
    Object.assign(mocks.voice, {
      joined: false,
      voiceSessionId: null,
      cameraReady: false,
      connectionState: "connecting",
    });
    mocks.voice.toggleCamera.mockClear();
    ring("first-call");
  });

  it("starts video through the call host before the voice roster arrives", async () => {
    mocks.chatState.voiceChannelStates[channelId] = [];
    const { loaded } = renderCall(DMCallRegionHost);
    fireEvent.click(
      await screen.findByRole("button", { name: "Join with video" }),
    );
    act(() => useCallStore.getState().acceptCall());
    Object.assign(mocks.voice, {
      joined: true,
      voiceSessionId: "first-session",
      cameraReady: true,
      connectionState: "connected",
    });
    await act(async () => loaded.resolve());

    await waitFor(() => expect(useCallVoiceStore.getState().joined).toBe(true));
    expect(mocks.voice.toggleCamera).toHaveBeenCalledOnce();
  });

  it.each(["Join voice", "Join with video"])(
    "%s in another DM leaves the incoming ring as it is",
    (name) => {
      const info = vi.spyOn(toast, "info").mockReturnValue("start-call");
      const leaveVoice = vi.fn();
      window.addEventListener("force-voice-disconnect", leaveVoice);
      onTestFinished(() => {
        info.mockRestore();
        window.removeEventListener("force-voice-disconnect", leaveVoice);
      });
      useCallStore.setState({ channelId: "channel-of-the-caller" });
      const ringing = useCallStore.getState();
      renderCall();
      fireEvent.click(screen.getByRole("button", { name }));

      expect(useCallStore.getState()).toEqual(ringing);
      expect(leaveVoice).not.toHaveBeenCalled();
      expect(getCallVideoJoin()).toBeUndefined();
      expect(info).toHaveBeenCalledExactlyOnceWith(
        "Answer or decline the incoming call first.",
        { id: "start-call", account: true },
      );
    },
  );

  it.each([
    ["Join voice", "ringing_outgoing"],
    ["Join with video", "ringing_outgoing"],
    ["Join voice", "active"],
    ["Join with video", "active"],
  ] as const)(
    "%s in another DM joins this call, not the one that is %s there",
    (name, status) => {
      const leaveOwnRing = vi.fn();
      Object.assign(mocks.chatState, { gateway: { leaveOwnRing } });
      onTestFinished(() => {
        getCallVideoJoin()?.cancel();
        Object.assign(mocks.chatState, { gateway: null });
      });
      useCallStore.setState({
        status,
        callId: "call-there",
        channelId: "channel-there",
        voiceRoomId: "room-there",
        remoteUser: { id: "user-9", username: "nine" },
        hasJoinedSFU: status === "active",
      });
      renderCall();
      fireEvent.click(screen.getByRole("button", { name }));

      expect(leaveOwnRing).toHaveBeenCalledOnce();
      expect(useCallStore.getState()).toMatchObject({
        status: "active",
        callId: null,
        channelId,
        voiceRoomId: roomSlug,
        remoteUser: { id: "user-2" },
        hasJoinedSFU: true,
      });
      expect(getCallVideoJoin() !== undefined).toBe(name === "Join with video");
    },
  );

  it("takes the place of a message that stays, and goes by itself", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const cards = () =>
      [...document.querySelectorAll("[data-sonner-toast]")].map(
        (card) => card.textContent,
      );
    render(<Toaster />);
    act(() => {
      toast.error("Not connected.", { id: "start-call", account: true });
    });
    await advance(20_000);
    expect(cards()).toEqual([expect.stringContaining("Not connected.")]);

    act(() => sayIncomingCallFirst());
    await advance(1000);
    act(() => sayIncomingCallFirst());
    await advance(3000);
    expect(cards()).toEqual([
      expect.stringContaining("Answer or decline the incoming call first."),
    ]);
    // 4 s from the last press, and the card's way out.
    await advance(1500);
    expect(cards()).toEqual([]);
  });

  it("stops the ring before a decline turns the sound on", () => {
    const sendCallDecline = vi.fn();
    const steps = [playRingStop, resumeSoundContext].map((step) =>
      vi.mocked(step).mockClear(),
    );
    Object.assign(mocks.chatState, { gateway: { sendCallDecline } });
    onTestFinished(() => {
      Object.assign(mocks.chatState, { gateway: null });
    });
    renderCall();
    fireEvent.click(screen.getByRole("button", { name: /decline/i }));
    const [ringStops, soundOn] = steps.map(
      (step) => step.mock.invocationCallOrder,
    );
    expect(ringStops).toHaveLength(1);
    expect(soundOn).toHaveLength(1);
    expect(ringStops[0]).toBeLessThan(soundOn[0]);
    expect(sendCallDecline).toHaveBeenCalledExactlyOnceWith("first-call");
  });

  it("does not start video on a later voice-only call when the first join was cancelled during loading", async () => {
    const { loaded } = renderCall();
    fireEvent.click(screen.getByRole("button", { name: "Join with video" }));
    act(() => useCallStore.getState().acceptCall());

    act(() => {
      useCallStore.getState().endCall("cancelled");
      ring("second-call");
    });
    fireEvent.click(screen.getByRole("button", { name: "Join voice" }));
    act(() => useCallStore.getState().acceptCall());
    Object.assign(mocks.voice, {
      joined: true,
      voiceSessionId: "second-session",
      cameraReady: true,
      connectionState: "connected",
    });
    await act(async () => loaded.resolve());

    await waitFor(() => expect(useCallVoiceStore.getState().joined).toBe(true));
    expect(mocks.voice.toggleCamera).not.toHaveBeenCalled();
  });

  it("starts video once the first call's delayed voice session is ready", async () => {
    const { loaded, rerender, Call } = renderCall();
    fireEvent.click(screen.getByRole("button", { name: "Join with video" }));
    act(() => useCallStore.getState().acceptCall());
    await act(async () => loaded.resolve());
    await waitFor(() =>
      expect(useCallVoiceStore.getState().toggleCamera).toBe(
        mocks.voice.toggleCamera,
      ),
    );
    expect(mocks.voice.toggleCamera).not.toHaveBeenCalled();

    Object.assign(mocks.voice, {
      joined: true,
      voiceSessionId: "first-session",
      connectionState: "connected",
    });
    rerender(<Call />);
    expect(mocks.voice.toggleCamera).not.toHaveBeenCalled();
    mocks.voice.cameraReady = true;
    rerender(<Call />);
    await waitFor(() =>
      expect(mocks.voice.toggleCamera).toHaveBeenCalledOnce(),
    );
    rerender(<Call />);
    expect(mocks.voice.toggleCamera).toHaveBeenCalledOnce();
  });

  it("drops the video request when the call region unmounts during loading", async () => {
    const { loaded, rerender, Call } = renderCall();
    fireEvent.click(screen.getByRole("button", { name: "Join with video" }));
    act(() => useCallStore.getState().acceptCall());
    rerender(<Call showRegion={false} />);
    Object.assign(mocks.voice, {
      joined: true,
      voiceSessionId: "first-session",
      cameraReady: true,
    });
    await act(async () => loaded.resolve());

    await waitFor(() => expect(useCallVoiceStore.getState().joined).toBe(true));
    expect(mocks.voice.toggleCamera).not.toHaveBeenCalled();
  });

  it("drops the video request if the voice session changes inside the same call", async () => {
    const { loaded, rerender, Call } = renderCall();
    fireEvent.click(screen.getByRole("button", { name: "Join with video" }));
    act(() => useCallStore.getState().acceptCall());
    Object.assign(mocks.voice, {
      joined: true,
      voiceSessionId: "first-session",
    });
    await act(async () => loaded.resolve());
    await waitFor(() =>
      expect(useCallVoiceStore.getState().voiceSessionId).toBe("first-session"),
    );

    Object.assign(mocks.voice, {
      voiceSessionId: "replacement-session",
      cameraReady: true,
    });
    rerender(<Call />);
    expect(mocks.voice.toggleCamera).not.toHaveBeenCalled();
  });
});
