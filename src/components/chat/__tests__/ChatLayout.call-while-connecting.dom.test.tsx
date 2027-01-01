// @vitest-environment jsdom

/**
 * A call started while a server voice channel is still connecting, on the real
 * chat page with the real stores. The voice sessions are faked: they connect
 * when the test says so, and end as the real hook's do (on unmount and on
 * `force-voice-disconnect`; see useVoiceChannel.lifecycle.test.ts).
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const voice = vi.hoisted(() => ({
  sessions: [] as {
    room: string;
    state: "lobby" | "connecting" | "joined" | "left";
    join: () => void;
    connect: () => void;
  }[],
}));

const prewarmAudioContext = vi.hoisted(() => vi.fn());
vi.mock("@/lib/voice/prewarm-audio-context", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prewarmAudioContext,
}));
vi.mock("@/lib/voice/socket-ticket-client", () => ({
  fetchSocketProtocols: async () => [],
  SocketTicketError: class extends Error {},
}));

vi.mock("@/hooks/useVoiceChannel", async () => {
  const React = await import("react");
  return {
    useVoiceChannel: (options: {
      channelId: string;
      roomSlug?: string;
      autoJoin?: boolean;
      onJoined?: () => void;
      onLeft?: () => void;
    }) => {
      const room = options.roomSlug ?? options.channelId;
      const latest = React.useRef(options);
      latest.current = options;
      const [joined, setJoined] = React.useState(false);
      React.useEffect(() => {
        const session: (typeof voice.sessions)[number] = {
          room,
          state: latest.current.autoJoin ? "connecting" : "lobby",
          join: () => {
            if (session.state === "lobby") session.state = "connecting";
          },
          connect: () => {
            if (session.state !== "connecting") return;
            session.state = "joined";
            setJoined(true);
            latest.current.onJoined?.();
          },
        };
        voice.sessions.push(session);
        const disconnect = () => {
          if (session.state === "left" || session.state === "lobby") return;
          session.state = "left";
          setJoined(false);
          latest.current.onLeft?.();
        };
        window.addEventListener("force-voice-disconnect", disconnect);
        return () => {
          session.state = "left";
          window.removeEventListener("force-voice-disconnect", disconnect);
        };
      }, [room]);
      return {
        sfu: null,
        joined,
        connectionState: "connected",
        // The call region reads it as a list, as the real hook gives it.
        gridItems: [],
      };
    },
  };
});
vi.mock("@/components/chat/voice-channel-view-chunk", async () => {
  const { useVoiceChannel } = await import("@/hooks/useVoiceChannel");
  const VoiceStage = (props: Parameters<typeof useVoiceChannel>[0]) => {
    useVoiceChannel(props);
    return null;
  };
  return { loadVoiceChannelView: async () => ({ default: VoiceStage }) };
});
vi.mock("@/components/chat/VoiceMediaManager", () => ({
  VoiceMediaManager: () => null,
}));
vi.mock("@/components/chat/IncomingCallModal", () => ({
  IncomingCallModal: () => null,
}));
vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_call_while_connecting",
  getKovaAuthUrl: () => "https://auth.test",
}));
vi.mock("@kova/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@kova/react")>()),
  useAuth: () => ({ userId: "user-a", isLoaded: true, isSignedIn: true }),
  useUser: () => ({ user: null, isLoaded: true, isSignedIn: true }),
  useKovaAuth: () => ({ isLoaded: true }),
}));
vi.mock("@tanstack/react-router", () => {
  const navigate = async () => {};
  return { Navigate: () => null, useNavigate: () => navigate };
});
// Left out, as they take most of the time here: the message box (with every
// emoji), the bar with the own controls, the profile editor, the screen share
// dialog and the panels loaded at idle.
vi.mock("@/components/chat/MessageInput", () => ({
  default: () => null,
  ComposerReadOnly: () => null,
}));
vi.mock("@/components/chat/VoiceDashboard", () => ({
  VoiceDashboard: () => null,
}));
vi.mock("@/components/UnifiedScreenShareModal", () => ({
  UnifiedScreenShareModal: () => null,
}));
vi.mock("@/components/chat/ProfileEditorModal", () => ({
  default: () => null,
}));
vi.mock("@/components/chat/lazy-panels", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  warmLazyPanels: () => () => {},
}));
vi.mock("@/components/CommandMenu", () => ({ default: () => null }));
vi.mock("@/components/chat/ChatGateway", () => ({ ChatGateway: () => null }));
vi.mock("@/components/chat/ConnectionReturn", () => ({
  ConnectionReturn: () => null,
}));
vi.mock("@/components/chat/ConnectionOverlay", () => ({
  ConnectionOverlay: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/chat/ImageViewerModal", () => ({
  ImageViewerModal: () => null,
}));
vi.mock("@/components/chat/SettingsHost", () => ({
  SettingsHost: () => null,
}));

class ChatSocket {
  static instances: ChatSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState = ChatSocket.CONNECTING;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  sent: { op: number }[] = [];
  constructor(readonly url: string) {
    ChatSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as { op: number });
  }
  close() {
    this.readyState = ChatSocket.CLOSED;
  }
  receive(frame: object) {
    act(() =>
      this.onmessage?.(
        new MessageEvent("message", { data: JSON.stringify(frame) }),
      ),
    );
  }
}

let endChat: (() => void) | undefined;

beforeAll(async () => {
  await import("../ChatLayout");
  await import("../VoiceSwitchModal");
  await import("../StartCallModal");
  await import("../DMCallRegion");
  await import("../CallVoiceManager");
}, 60_000);

beforeEach(() => {
  voice.sessions.length = 0;
  ChatSocket.instances = [];
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("WebSocket", ChatSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(null, { status: 404 })),
  );
});

afterEach(() => {
  endChat?.();
  endChat = undefined;
  vi.unstubAllGlobals();
});

/** The chat page on a voice channel that connects; `inCall`: who is in the DM's room. */
async function connectingToAChannel(inCall: string[]) {
  vi.resetModules();
  const auth = await import("@/lib/auth-state");
  auth.resetAuthStateForTests();
  const desktop = await import("@/lib/desktop-auth");
  await desktop.acceptExplicitSignIn("tok_a", "user-a");
  const preferences = await import("../voice-confirmation-preferences");
  localStorage.setItem(preferences.START_CALL_CONFIRM_KEY, "true");
  const { useChatStore } = await import("@/stores/chat-store");
  const { useCallStore } = await import("@/stores/useCallStore");
  useCallStore.getState().reset();
  const { ChatLayout } = await import("../ChatLayout");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  render(
    <TooltipProvider>
      <ChatLayout userId="user-a" />
    </TooltipProvider>,
  );

  const { gateway } = useChatStore.getState();
  act(() => gateway.initGateway("user-a"));
  endChat = gateway.disconnectGateway;
  await waitFor(() => expect(ChatSocket.instances).toHaveLength(1));
  const socket = ChatSocket.instances[0]!;
  act(() => {
    socket.readyState = ChatSocket.OPEN;
    socket.onopen?.(new Event("open"));
  });
  socket.receive({ op: 8, d: { heartbeat_interval: 45_000 } });
  socket.receive({ op: 2, d: { participant_id: "session-1" } });
  const event = (name: string, data: object) =>
    socket.receive({ op: 19, d: { seq: 1, event: name, data } });
  event("VOICE_CHANNEL_STATES", {
    voice_states: {
      "dm-b": inCall.map((user_id) => ({
        user_id,
        name: user_id,
        self_mute: false,
        self_deaf: false,
        self_video: false,
        self_stream: false,
      })),
    },
  });
  const openChannel = () =>
    act(() =>
      useChatStore.setState({
        activeServerId: "server-1",
        activeChannelId: "voice-1",
        channels: [
          {
            id: "voice-1",
            server_id: "server-1",
            name: "Lounge",
            channel_type: "voice",
            position: 0,
          },
        ] as never,
      }),
    );
  openChannel();
  await waitFor(() => expect(voice.sessions).toHaveLength(1));
  voice.sessions[0]!.join();
  expect(voice.sessions[0]).toMatchObject({
    room: "voice-1",
    state: "connecting",
  });
  const callB = () =>
    act(() => {
      window.dispatchEvent(
        new CustomEvent("request-start-call", {
          detail: { userId: "user-b", displayName: "B", channelId: "dm-b" },
        }),
      );
    });
  return { channel: voice.sessions[0]!, socket, event, callB, openChannel };
}

/** The rooms this tab is in, or on its way into. */
const rooms = () =>
  voice.sessions
    .filter(({ state }) => state === "connecting" || state === "joined")
    .map(({ room }) => room);

it("leaves a voice channel that is still connecting for a call it joins", async () => {
  const { channel, callB } = await connectingToAChannel(["user-b"]);

  callB();
  await waitFor(() => expect(rooms()).toContain("dm-call-user-a-user-b"));
  act(() => channel.connect());

  expect(rooms()).toEqual(["dm-call-user-a-user-b"]);
});

const ringing = {
  call_id: "call-1",
  callee_id: "user-b",
  callee_name: "B",
  channel_id: "dm-b",
};

it.each(["accepted", "declined", "timeout"])(
  "leaves a voice channel that connects while the ring is on its way, once it is %s",
  async (reason) => {
    const { channel, socket, event, callB } = await connectingToAChannel([]);

    callB();
    expect(socket.sent.filter(({ op }) => op === 36)).toHaveLength(1);
    act(() => channel.connect());
    event("CALL_RINGING", ringing);
    event("CALL_RING_STOP", { call_id: "call-1", reason });
    await waitFor(() => expect(rooms()).toContain("dm-call-user-a-user-b"));

    expect(rooms()).toEqual(["dm-call-user-a-user-b"]);
  },
);

it("leaves a voice channel joined while the ring is out, once it is answered", async () => {
  const { event, callB, openChannel } = await connectingToAChannel([]);

  callB();
  event("CALL_RINGING", ringing);
  await waitFor(() => expect(rooms()).toEqual([]));
  openChannel();
  await waitFor(() => expect(voice.sessions).toHaveLength(2));
  voice.sessions[1]!.join();
  act(() => voice.sessions[1]!.connect());
  expect(rooms()).toEqual(["voice-1"]);
  event("CALL_RING_STOP", { call_id: "call-1", reason: "accepted" });
  await waitFor(() => expect(rooms()).toContain("dm-call-user-a-user-b"));

  expect(rooms()).toEqual(["dm-call-user-a-user-b"]);
});

it("keeps the channel while the ring is refused", async () => {
  const { channel, event, callB } = await connectingToAChannel([]);

  callB();
  act(() => channel.connect());
  event("CALL_RING_STOP", { call_id: null, reason: "busy" });

  expect(rooms()).toEqual(["voice-1"]);
});

describe("the question before a call, in a voice channel", () => {
  const dms = [
    {
      id: "dm-b",
      recipient: { id: "user-b", username: "b", display_name: "B" },
    },
    {
      id: "dm-c",
      recipient: { id: "user-c", username: "c", display_name: "C" },
    },
  ];

  async function inAChannel() {
    const { channel, callB } = await connectingToAChannel([]);
    act(() => channel.connect());
    const { useChatStore } = await import("@/stores/chat-store");
    const open = (activeChannelId: string) =>
      act(() =>
        useChatStore.setState({
          activeServerId: "@me",
          activeChannelId,
          dmChannels: dms as never,
        }),
      );
    return { callB, open };
  }

  it("names who you call while the chat with someone else is open", async () => {
    const { callB, open } = await inAChannel();
    open("dm-c");

    callB();

    expect(
      await screen.findByRole("dialog", { name: "Switch to B?" }),
    ).toBeVisible();
  });

  it("names who you call while a server channel is open", async () => {
    const { callB } = await inAChannel();

    callB();

    expect(
      await screen.findByRole("dialog", { name: "Switch to B?" }),
    ).toBeVisible();
  });

  it("still names who you call when another chat opens behind it", async () => {
    const { callB, open } = await inAChannel();
    open("dm-b");
    callB();
    const dialog = await screen.findByRole("dialog", { name: "Switch to B?" });

    open("dm-c");

    expect(dialog).toHaveAccessibleName("Switch to B?");
  });

  it.each(["Cancel", "Start call"])(
    "keeps the name in the call question while it closes on %s",
    async (answer) => {
      const { callB } = await inAChannel();
      localStorage.removeItem("rm-start-call-skip-confirm");
      callB();
      const title = await screen.findByText("Call B?");

      fireEvent.click(screen.getByText(answer));
      await waitFor(() => expect(title).not.toBeInTheDocument());

      expect(title).toHaveTextContent("Call B?");
    },
  );

  it("names the person whose chat is open for its call button", async () => {
    const { open } = await inAChannel();
    open("dm-b");

    fireEvent.click(
      await screen.findByRole("button", { name: "Start voice call" }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Switch to B?" }),
    ).toBeVisible();
  });
});

describe("joining the call that runs in another DM", () => {
  const roomB = "dm-call-user-a-user-b";
  const roomC = "dm-call-user-a-user-c";

  /** B's chat with its running call; this tab is in `session`. */
  async function atTheCallOfB(session: "channel" | "call" | "none") {
    const page = await connectingToAChannel(["user-b"]);
    const { useChatStore } = await import("@/stores/chat-store");
    const { useCallStore } = await import("@/stores/useCallStore");
    const { getCallVideoJoin } = await import("../call-video-join");
    const calls = () => useCallStore.getState();
    const join = (peer: string) =>
      act(() =>
        calls().joinRunningCall({
          remoteUser: { id: `user-${peer}`, username: peer },
          channelId: `dm-${peer}`,
          voiceRoomId: `dm-call-user-a-user-${peer}`,
          joinedAt: 1,
        }),
      );
    const open = (activeChannelId: string) =>
      act(() =>
        useChatStore.setState({
          user: { id: "user-a", username: "a" } as never,
          activeServerId: "@me",
          activeChannelId,
          dmChannels: ["b", "c"].map((id) => ({
            id: `dm-${id}`,
            recipient: {
              id: `user-${id}`,
              username: id,
              display_name: id.toUpperCase(),
            },
          })) as never,
        }),
      );
    if (session === "channel") act(() => page.channel.connect());
    else act(() => window.dispatchEvent(new Event("force-voice-disconnect")));
    open("dm-b");
    if (session === "call") {
      join("c");
      await waitFor(() => expect(rooms()).toEqual([roomC]));
    }
    // The call area is its own chunk: wait for the load, not for a time.
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(screen.getByLabelText("Join voice")).toBeVisible();
    prewarmAudioContext.mockClear();
    const sent = page.socket.sent.length;
    return {
      ...page,
      open,
      join,
      calls,
      getCallVideoJoin,
      newFrames: () => page.socket.sent.slice(sent),
      callOfBEnds: () =>
        useChatStore.setState({ voiceChannelStates: { "dm-b": [] } }),
    };
  }
  // By label and text: a search by role reads the whole page each time.
  const press = (label: string) =>
    fireEvent.click(screen.getByLabelText(label));
  const answer = (label: string) => fireEvent.click(screen.getByText(label));
  const question = () => screen.findByText("Switch to B?");
  const noQuestion = () =>
    expect(screen.queryByText(/^Switch to /)).not.toBeInTheDocument();
  const joinsOfB = () =>
    voice.sessions.filter(({ room }) => room === roomB).length;

  it.each([
    ["Join voice", "channel", "voice-1"],
    ["Join with video", "call", roomC],
  ] as const)(
    "%s from a %s asks, and joins once on Switch",
    async (name, session, room) => {
      const at = await atTheCallOfB(session);
      const before = at.calls();

      press(name);

      await question();
      expect(rooms()).toEqual([room]);
      expect(at.calls()).toEqual(before);
      expect(at.newFrames()).toEqual([]);
      expect(at.getCallVideoJoin()).toBeUndefined();
      expect(prewarmAudioContext).not.toHaveBeenCalled();

      answer("Switch");
      await waitFor(() => expect(rooms()).toEqual([roomB]));
      expect(joinsOfB()).toBe(1);
      expect(at.getCallVideoJoin() !== undefined).toBe(
        name === "Join with video",
      );
    },
  );

  it("leaves everything as it was on Cancel", async () => {
    const at = await atTheCallOfB("call");
    const before = at.calls();

    press("Join with video");
    await question();
    answer("Cancel");

    await waitFor(noQuestion);
    expect(rooms()).toEqual([roomC]);
    expect(at.calls()).toEqual(before);
    expect(at.newFrames()).toEqual([]);
    expect(at.getCallVideoJoin()).toBeUndefined();
    expect(prewarmAudioContext).not.toHaveBeenCalled();
  });

  it("asks on after the own call ends, until that call ends", async () => {
    const at = await atTheCallOfB("call");
    press("Join voice");
    const title = await question();

    act(() => at.calls().endCall("left"));
    expect(title).toBeVisible();
    act(at.callOfBEnds);

    await waitFor(noQuestion);
    expect(joinsOfB()).toBe(0);
  });

  it("stops asking once that call was joined another way", async () => {
    const at = await atTheCallOfB("call");
    press("Join voice");
    await question();

    at.join("b");

    await waitFor(noQuestion);
    await waitFor(() => expect(rooms()).toEqual([roomB]));
  });

  it("joins the call that was clicked when another chat opens", async () => {
    const at = await atTheCallOfB("call");
    press("Join with video");
    await question();

    at.open("dm-c");
    await waitFor(() =>
      expect(screen.queryByLabelText("Join with video")).toBeNull(),
    );
    answer("Switch");

    await waitFor(() => expect(rooms()).toEqual([roomB]));
    expect(at.calls()).toMatchObject({
      channelId: "dm-b",
      remoteUser: { id: "user-b" },
    });
    expect(at.getCallVideoJoin()).toBeDefined();
  });

  it("joins at once when the question is off", async () => {
    await atTheCallOfB("channel");
    const { VOICE_SWITCH_CONFIRM_KEY } =
      await import("../voice-confirmation-preferences");
    localStorage.setItem(VOICE_SWITCH_CONFIRM_KEY, "true");

    press("Join voice");

    await waitFor(() => expect(rooms()).toEqual([roomB]));
    noQuestion();
  });

  it("does not ask without a session, nor for the call it is in", async () => {
    const at = await atTheCallOfB("none");

    press("Join voice");
    await waitFor(() => expect(rooms()).toEqual([roomB]));
    noQuestion();

    act(() => at.calls().leaveCall());
    press("Join voice");
    await waitFor(() => expect(joinsOfB()).toBe(2));
    noQuestion();
  });

  it("does not ask when the answer is to a ring", async () => {
    const at = await atTheCallOfB("channel");
    at.event("CALL_RING", {
      call_id: "call-b",
      caller_id: "user-b",
      caller_name: "B",
      channel_id: "dm-b",
    });

    press("Join voice");

    expect(at.newFrames()).toEqual([
      expect.objectContaining({ d: { call_id: "call-b" } }),
    ]);
    expect(rooms()).toEqual([]);
    noQuestion();
  });
});
