// @vitest-environment jsdom

/**
 * The text chat of a voice channel you look at while you are in another voice
 * channel or in a call, on the real chat page with the real stores. The voice
 * sessions are faked: they join and end only as the real hook's do.
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { WIDE_QUERY } from "@/hooks/useMediaQuery";
import { GatewayOp } from "@/lib/gateway-protocol";
import { VOICE_MOVE_EVENT } from "@/lib/voice/voice-move-client";

const voice = vi.hoisted(() => ({
  sessions: [] as {
    room: string;
    state: "lobby" | "connecting" | "joined" | "left";
    join: () => void;
    connect: () => void;
    leave: () => void;
  }[],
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
          leave: () => {
            if (session.state === "left" || session.state === "lobby") return;
            session.state = "left";
            setJoined(false);
            latest.current.onLeft?.();
          },
        };
        voice.sessions.push(session);
        window.addEventListener("force-voice-disconnect", session.leave);
        return () => {
          session.state = "left";
          window.removeEventListener("force-voice-disconnect", session.leave);
        };
      }, [room]);
      // The real hook also joins when it is asked to after it was mounted.
      const { autoJoin } = options;
      React.useEffect(() => {
        if (!autoJoin) return;
        voice.sessions.findLast((s) => s.room === room)?.join();
      }, [autoJoin, room]);
      return { sfu: null, joined, connectionState: "connected" };
    },
  };
});
vi.mock("@/components/chat/voice-channel-view-chunk", async () => {
  const { useEffect } = await import("react");
  const { useVoiceChannel } = await import("@/hooks/useVoiceChannel");
  const { VoiceLanding } = await import("@/components/voice/VoiceLanding");
  const VoiceStage = (
    props: Parameters<typeof useVoiceChannel>[0] & {
      channelName: string;
      showTextChat: boolean;
      onToggleTextChat: () => void;
      onStreamStateUpdate: (state: {
        joined: true;
        handleLeave: () => void;
      }) => void;
      onBeforeJoin?: (join: () => void) => void;
    },
  ) => {
    const { joined } = useVoiceChannel(props);
    const { onStreamStateUpdate } = props;
    useEffect(() => {
      if (!joined) return;
      onStreamStateUpdate({
        joined: true,
        handleLeave: () =>
          voice.sessions.find((s) => s.state === "joined")?.leave(),
      });
    }, [joined, onStreamStateUpdate]);
    return joined ? (
      <p>Stage</p>
    ) : (
      <VoiceLanding
        channelName={props.channelName}
        vcMembers={[]}
        handleJoin={() => props.onBeforeJoin?.(() => {})}
        showTextChat={props.showTextChat}
        onToggleTextChat={props.onToggleTextChat}
      />
    );
  };
  return { loadVoiceChannelView: async () => ({ default: VoiceStage }) };
});
vi.mock("@/components/chat/ChatArea", () => ({
  default: (props: {
    channelId: string;
    jumpToMessageId?: string | null;
    onJumped?: () => void;
    onClose?: () => void;
  }) => (
    <div data-testid="chat" data-channel={props.channelId}>
      <output>{props.jumpToMessageId ?? "no jump"}</output>
      <textarea aria-label="Message" />
      <button onClick={props.onJumped}>Jump done</button>
      <button onClick={props.onClose}>Hide chat</button>
    </div>
  ),
}));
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

const JOIN_OR_LEAVE = [
  GatewayOp.VoiceChannelJoin,
  GatewayOp.VoiceChannelLeave,
  GatewayOp.CallEnd,
];

let endChat: (() => void) | undefined;
const cleanUp: (() => void)[] = [];

beforeAll(async () => {
  await import("../ChatLayout");
  await import("../VoiceDashboard");
  await vi.importActual("@/components/CommandMenu");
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
  for (const undo of cleanUp.splice(0)) undo();
  vi.unstubAllGlobals();
});

const channel = (id: string, name: string) => ({
  id,
  server_id: "server-1",
  name,
  channel_type: "voice",
  position: 0,
});

/** A window wide enough for the chat to sit beside the page. */
const dockPanels = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === WIDE_QUERY,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

const connecting = (room: string) =>
  waitFor(() => {
    const found = voice.sessions.find(
      (s) => s.room === room && s.state === "connecting",
    );
    expect(found).toBeDefined();
    return found!;
  });

/** The chat page, in the voice channel "voice-1" or in a call with B. */
async function inVoice(where: "channel" | "call") {
  vi.resetModules();
  const auth = await import("@/lib/auth-state");
  auth.resetAuthStateForTests();
  const desktop = await import("@/lib/desktop-auth");
  await desktop.acceptExplicitSignIn("tok_a", "user-a");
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

  const room = where === "channel" ? "voice-1" : "dm-call-user-a-user-b";
  const channels = [
    channel("voice-1", "Lounge"),
    channel("voice-2", "Workshop"),
  ];
  act(() =>
    useChatStore.setState({
      activeServerId: "server-1",
      activeChannelId: where === "channel" ? "voice-1" : null,
      channels: channels as never,
    }),
  );
  if (where === "call") {
    socket.receive({
      op: 19,
      d: {
        seq: 1,
        event: "VOICE_CHANNEL_STATES",
        data: {
          voice_states: {
            "dm-b": [
              {
                user_id: "user-b",
                name: "B",
                self_mute: false,
                self_deaf: false,
                self_video: false,
                self_stream: false,
              },
            ],
          },
        },
      },
    });
    const preferences = await import("../voice-confirmation-preferences");
    localStorage.setItem(preferences.START_CALL_CONFIRM_KEY, "true");
    act(() => {
      window.dispatchEvent(
        new CustomEvent("request-start-call", {
          detail: { userId: "user-b", displayName: "B", channelId: "dm-b" },
        }),
      );
    });
  }
  const session = await waitFor(() => {
    const found = voice.sessions.find((s) => s.room === room);
    expect(found).toBeDefined();
    return found!;
  });
  session.join();
  act(() => session.connect());
  expect(session.state).toBe("joined");
  act(() =>
    useChatStore.setState({
      servers: [{ id: "server-1", name: "Home" }] as never,
      channelsByServerId: { "server-1": channels } as never,
    }),
  );

  const disconnects = vi.fn();
  window.addEventListener("force-voice-disconnect", disconnects);
  cleanUp.push(() =>
    window.removeEventListener("force-voice-disconnect", disconnects),
  );
  vi.mocked(fetch).mockClear();
  socket.sent = [];
  const go = (detail: {
    serverId: string;
    channelId: string;
    messageId?: string;
  }) =>
    act(() => {
      window.dispatchEvent(new CustomEvent("navigate-channel", { detail }));
    });
  return {
    go,
    /** The running session ends, as when the other side hangs up. */
    end: () =>
      act(() => {
        window.dispatchEvent(new CustomEvent("force-voice-disconnect"));
      }),
    /** Still in `room`, not on the way into "voice-2", and nothing asked for either. */
    untouched: () => {
      expect(
        voice.sessions.filter((s) => s.room === room && s.state === "joined"),
      ).toEqual([session]);
      expect(
        voice.sessions.filter((s) => s.room === "voice-2").map((s) => s.state),
      ).not.toContain("connecting");
      expect(disconnects).not.toHaveBeenCalled();
      expect(
        vi
          .mocked(fetch)
          .mock.calls.map(([input]) => String(input))
          .filter((url) => url.includes("/voice")),
      ).toEqual([]);
      expect(
        socket.sent.filter(({ op }) => JOIN_OR_LEAVE.includes(op)),
      ).toEqual([]);
    },
  };
}

describe.each(["channel", "call"] as const)("in a voice %s", (where) => {
  it("opens another voice channel's chat on the message it jumps to", async () => {
    const { go, untouched } = await inVoice(where);

    go({ serverId: "server-1", channelId: "voice-2", messageId: "m1" });

    const chat = await screen.findByTestId("chat");
    expect(chat.dataset.channel).toBe("voice-2");
    expect(chat.querySelector("output")?.textContent).toBe("m1");
    // Behind the chat, which is a sheet at this width.
    const landing = await screen.findByRole("heading", {
      name: "Workshop",
      hidden: true,
    });
    expect(landing.closest(".hidden")).toBeNull();
    // A call has its stage in the direct chat, not on this page.
    if (where === "channel") {
      expect(screen.getByText("Stage").closest(".hidden")).not.toBeNull();
    }
    untouched();

    fireEvent.click(screen.getByText("Jump done"));
    expect(chat.querySelector("output")?.textContent).toBe("no jump");
    untouched();
  });

  it("stays in it when a jump finds no chat to open", async () => {
    const { go, untouched } = await inVoice(where);
    const before = [window.location.href, document.body.innerHTML];
    const { toast } = await import("@/components/ui/toast");
    const say = vi.spyOn(toast, "error");

    go({ serverId: "server-gone", channelId: "voice-9", messageId: "m1" });

    expect(say).toHaveBeenCalledWith("That chat isn't available.");
    expect([window.location.href, document.body.innerHTML]).toEqual(before);
    untouched();
  });

  it("shows and hides that chat with its buttons", async () => {
    const { go, untouched } = await inVoice(where);
    go({ serverId: "server-1", channelId: "voice-2" });
    const show = await screen.findByRole("button", { name: "Show chat" });
    expect(screen.queryByTestId("chat")).toBeNull();

    fireEvent.click(show);
    expect(screen.getByTestId("chat").dataset.channel).toBe("voice-2");
    untouched();

    fireEvent.click(screen.getByText("Hide chat"));
    await waitFor(() => expect(screen.queryByTestId("chat")).toBeNull());
    untouched();
  });

  it("keeps the open chat as it is when that session ends", async () => {
    const { go, end } = await inVoice(where);
    go({ serverId: "server-1", channelId: "voice-2", messageId: "m1" });
    const chat = await screen.findByTestId("chat");

    end();

    await waitFor(() =>
      expect(voice.sessions.some((s) => s.state === "joined")).toBe(false),
    );
    expect(screen.getByTestId("chat")).toBe(chat);
  });

  it("keeps that chat, with what is typed, when you join its channel", async () => {
    dockPanels();
    const { go } = await inVoice(where);
    localStorage.setItem("rm-voice-switch-skip-confirm", "true");
    go({ serverId: "server-1", channelId: "voice-2", messageId: "m1" });
    const box = await screen.findByLabelText("Message");
    await userEvent.type(box, "On my way");

    await userEvent.click(
      await screen.findByRole("button", { name: "Join voice" }),
    );
    const next = await connecting("voice-2");
    act(() => next.connect());

    expect(next.state).toBe("joined");
    expect(screen.getByLabelText("Message")).toBe(box);
    expect(box).toHaveValue("On my way");
  });
});

it("opens no chat when a moderator moves you while you look at another server", async () => {
  dockPanels();
  const { go } = await inVoice("channel");
  const { useChatStore } = await import("@/stores/chat-store");
  const { servers, channelsByServerId } = useChatStore.getState();
  act(() =>
    useChatStore.setState({
      servers: [...servers, { id: "server-2", name: "Away" }] as never,
      channelsByServerId: { ...channelsByServerId, "server-2": [] },
    }),
  );
  go({ serverId: "server-1", channelId: "voice-1", messageId: "m1" });
  await screen.findByTestId("chat");
  act(() =>
    useChatStore.getState().dispatch({
      type: "SWITCH_SERVER",
      serverId: "server-2",
      channelId: null,
    }),
  );

  act(() => {
    window.dispatchEvent(
      new CustomEvent(VOICE_MOVE_EVENT, {
        cancelable: true,
        detail: { serverId: "server-1", channelId: "voice-2" },
      }),
    );
  });
  const next = await connecting("voice-2");
  act(() => next.connect());

  expect(await screen.findByText("Stage")).toBeVisible();
  expect(screen.queryByTestId("chat")).toBeNull();
});

it("still opens the chat of the voice channel you are in beside its stage", async () => {
  const { go, untouched } = await inVoice("channel");

  go({ serverId: "server-1", channelId: "voice-1", messageId: "m1" });

  const chat = await screen.findByTestId("chat");
  expect(chat.dataset.channel).toBe("voice-1");
  expect(chat.querySelector("output")?.textContent).toBe("m1");
  expect(screen.getAllByTestId("chat")).toHaveLength(1);
  untouched();
});

describe("the chat you opened on a voice channel, on another server's voice channel", () => {
  /** In "Lounge" on "Home", with "Away" and its "Porch" to go to. */
  async function withAnotherServer() {
    dockPanels();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollIntoView ??= () => {};
    const page = await inVoice("channel");
    const { useChatStore } = await import("@/stores/chat-store");
    const { servers, channelsByServerId } = useChatStore.getState();
    // The page waits for the voice panel's code before it shows the rest.
    await import("../VoiceDashboard");
    const porch = { ...channel("voice-9", "Porch"), server_id: "server-2" };
    act(() =>
      useChatStore.setState({
        // Whose panel the call is shown in.
        user: { id: "user-a", username: "a", display_name: "A" } as never,
        servers: [...servers, { id: "server-2", name: "Away" }] as never,
        channelsByServerId: {
          ...channelsByServerId,
          "server-2": [porch],
        } as never,
      }),
    );
    await screen.findByRole("button", { name: /Open the call$/ });
    return {
      ...page,
      toLounge: () => page.go({ serverId: "server-1", channelId: "voice-1" }),
      toPorch: () => page.go({ serverId: "server-2", channelId: "voice-9" }),
      channelOfChat: () =>
        screen.queryByTestId("chat")?.dataset.channel ?? "no chat",
      at: () => useChatStore.getState().activeChannelId,
    };
  }

  const openPorchChat = async () =>
    userEvent.click(await screen.findByRole("button", { name: "Show chat" }));

  it("is not there when the voice panel takes you back to your call", async () => {
    const { toPorch, channelOfChat, at } = await withAnotherServer();
    toPorch();
    await openPorchChat();
    expect(channelOfChat()).toBe("voice-9");

    await userEvent.click(
      screen.getByRole("button", { name: /Open the call$/ }),
    );

    expect(at()).toBe("voice-1");
    expect(channelOfChat()).toBe("no chat");
  });

  it("is not there when the command menu takes you to it", async () => {
    const { toLounge, toPorch, go, channelOfChat, at } =
      await withAnotherServer();
    const { default: CommandMenu } = await vi.importActual<
      typeof import("@/components/CommandMenu")
    >("@/components/CommandMenu");
    render(<CommandMenu />);
    toPorch();
    toLounge();
    go({ serverId: "server-1", channelId: "voice-1", messageId: "m1" });
    await screen.findByTestId("chat");

    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.click(await screen.findByRole("option", { name: /Porch/ }));

    expect(at()).toBe("voice-9");
    expect(channelOfChat()).toBe("no chat");
    expect(
      await screen.findByRole("button", { name: "Show chat" }),
    ).toBeVisible();
  });

  it("is there again when you come back, unless you opened the other one's", async () => {
    const { toLounge, toPorch, go, channelOfChat } = await withAnotherServer();
    go({ serverId: "server-1", channelId: "voice-1", messageId: "m1" });
    await screen.findByTestId("chat");

    toPorch();
    expect(channelOfChat()).toBe("no chat");
    toLounge();
    expect(channelOfChat()).toBe("voice-1");

    toPorch();
    await openPorchChat();
    expect(channelOfChat()).toBe("voice-9");
    toLounge();
    expect(channelOfChat()).toBe("no chat");
  });

  it("is there again when the voice panel takes you back on the same server", async () => {
    const { go, channelOfChat, at } = await withAnotherServer();
    const { useChatStore } = await import("@/stores/chat-store");
    go({ serverId: "server-1", channelId: "voice-1", messageId: "m1" });
    await screen.findByTestId("chat");
    act(() =>
      useChatStore.getState().dispatch({
        type: "SWITCH_SERVER",
        serverId: "server-1",
        channelId: "voice-2",
      }),
    );
    expect(channelOfChat()).toBe("no chat");

    await userEvent.click(
      screen.getByRole("button", { name: /Open the call$/ }),
    );

    expect(at()).toBe("voice-1");
    expect(channelOfChat()).toBe("voice-1");
  });
});

it("stays hidden when you press Hide chat twice", async () => {
  const { go } = await inVoice("channel");
  go({ serverId: "server-1", channelId: "voice-2", messageId: "m1" });
  const hide = await screen.findByText("Hide chat");

  // Both before the page has shown the first.
  act(() => {
    hide.click();
    hide.click();
  });

  await waitFor(() => expect(screen.queryByTestId("chat")).toBeNull());
  expect(screen.getByRole("button", { name: "Show chat" })).toBeVisible();
});
