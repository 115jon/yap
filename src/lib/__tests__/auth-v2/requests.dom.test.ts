// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { decodeChatGatewayServerFrame } from "../../gateway-protocol";
import { initialState } from "../../chat-reducer";
import { deferred, installTwoTabs } from "./two-tabs";
import {
  firstToken,
  inspectFetch,
  loadAuthTab,
  publishableKey,
  readAuthRecord,
  secondToken,
} from "./legacy-baseline";

const ticketPath = "/api/voice/socket-ticket";
const admissionPath = "/api/voice/admission";
const mintPath = "/auth/session-token";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: publishableKey,
  getKovaAuthUrl: () => window.location.origin,
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform")>()),
  apiUrl: (path: string) => path,
  getApiBaseUrl: () => window.location.origin,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function signedInTabs<T>(loadFeatures: () => Promise<T>) {
  const harness = installTwoTabs();
  const first = await loadAuthTab(harness, "first", loadFeatures);
  const second = await loadAuthTab(harness, "second");
  expect(
    await harness.run("first", () => first.signIn(firstToken, "user-first")),
  ).toBe(true);
  return { harness, first, second };
}

it("drops a queued sound-settings patch when its author is replaced (see docs/auth.md I2)", async () => {
  const { harness, first, second } = await signedInTabs(
    () => import("@/stores/useSoundSettingsStore"),
  );
  const response = deferred<Response>();
  const patchStarted = deferred<void>();
  const requests: ReturnType<typeof inspectFetch>[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const request = inspectFetch(input, init);
    requests.push(request);
    if (requests.length === 1) {
      patchStarted.resolve();
      return response.promise;
    }
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  const { useSoundSettingsStore } = first.features!;

  harness.run("first", () => {
    const store = useSoundSettingsStore.getState();
    store.setCurrentUser("user-first");
    store.updateSettings({ soundboardVolume: 25 });
    store.updateSettings({ soundboardVolume: 50 });
  });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  await patchStarted.promise;
  expect(requests).toEqual([
    {
      path: "/api/users/me",
      method: "PATCH",
      bearer: firstToken,
      body: { sound_settings: { soundboardVolume: 25 } },
    },
  ]);
  expect(
    await harness.run("second", () =>
      second.signIn(secondToken, "user-second"),
    ),
  ).toBe(true);
  harness.run("first", () => first.verify(secondToken, "user-second"));
  response.resolve(Response.json({}));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  expect(requests.map(({ bearer, body }) => ({ bearer, body }))).toEqual([
    { bearer: firstToken, body: { sound_settings: { soundboardVolume: 25 } } },
  ]);
});

class TestSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: TestSocket[] = [];
  readyState = TestSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor() {
    TestSocket.instances.push(this);
  }

  close() {
    this.readyState = TestSocket.CLOSED;
  }

  send() {}
}

it("ignores late room credentials instead of admitting the old voice participant as the new account (see docs/auth.md I2)", async () => {
  const { harness, first, second } = await signedInTabs(
    () => import("../../voice/gateways/voice-gateway"),
  );
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      requests.push(inspectFetch(input, init));
      return Response.json({
        voice_ticket: "voice-ticket",
        participant_id: "first-participant",
      });
    }),
  );
  TestSocket.instances = [];
  vi.stubGlobal("WebSocket", TestSocket);
  const { VoiceGateway } = first.features!;
  const voice = harness.run("first", () => new VoiceGateway());
  const target = { channelId: "voice-channel" };
  const url = (path: string) => `ws://${window.location.host}${path}`;
  try {
    harness.run("first", () => voice.prepareVoice("voice-room", url, target));
    await vi.waitFor(() => expect(TestSocket.instances).toHaveLength(1));
    expect(requests[0]).toMatchObject({
      path: admissionPath,
      bearer: firstToken,
    });

    expect(
      await harness.run("second", () =>
        second.signIn(secondToken, "user-second"),
      ),
    ).toBe(true);
    harness.run("first", () => voice.forceReconnect());
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    // This is the public callback target used when Ready/MediaReady supplies
    // the credentials of the original room after the account has changed.
    harness.run("first", () => {
      voice.connectVoice(
        "first-participant",
        "first-voice-token",
        "voice-room",
        url,
        target,
      );
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(requests.filter(({ bearer }) => bearer === secondToken)).toEqual([]);
  } finally {
    harness.run("first", () => voice.disconnect());
  }
});

it("retries a recovering ticket using mint identity without an extra session lookup (see docs/auth.md I9)", async () => {
  const { harness, first } = await signedInTabs(
    () => import("../../voice/socket-ticket-client"),
  );
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = inspectFetch(input, init);
      requests.push(request);
      if (request.path === ticketPath) {
        return request.bearer === secondToken
          ? Response.json({ ticket: "reconnected" })
          : Response.json(null, { status: 401 });
      }
      if (request.path === mintPath) {
        return Response.json({
          sessionToken: secondToken,
          userId: "user-first",
          expiresAt: "2099-01-01T00:00:00.000Z",
        });
      }
      throw new Error(`Unexpected request ${request.path}`);
    }),
  );
  const { fetchSocketProtocols } = first.features!;

  await expect(
    harness.run("first", () => fetchSocketProtocols({ audience: "global" })),
  ).resolves.toContain("ralph.ticket.reconnected");
  expect(
    requests.map(({ method, path, bearer }) => [method, path, bearer]),
  ).toEqual([
    ["POST", ticketPath, firstToken],
    ["POST", mintPath, null],
    ["POST", ticketPath, secondToken],
  ]);
});

it.each([
  [
    "the user",
    { sessionToken: secondToken, expiresAt: "2099-01-01T00:00:00.000Z" },
  ],
  ["the expiry", { sessionToken: secondToken, userId: "user-first" }],
  [
    "a null expiry",
    { sessionToken: secondToken, userId: "user-first", expiresAt: null },
  ],
])(
  "keeps a minted candidate unverified when the mint lacks %s (see docs/auth.md I2)",
  async (_, body) => {
    const { harness, first } = await signedInTabs(
      () => import("../../voice/socket-ticket-client"),
    );
    const requests: ReturnType<typeof inspectFetch>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const request = inspectFetch(input, init);
        requests.push(request);
        if (request.path === ticketPath)
          return Response.json(null, { status: 401 });
        if (request.path === mintPath) return Response.json(body);
        throw new Error(`Unexpected request ${request.path}`);
      }),
    );
    const { fetchSocketProtocols } = first.features!;

    await expect(
      harness.run("first", () => fetchSocketProtocols({ audience: "global" })),
    ).rejects.toBeDefined();
    expect(
      requests.flatMap(({ path, bearer }) =>
        path === ticketPath ? [bearer] : [],
      ),
    ).toEqual([firstToken]);
    expect(
      harness.run("first", () => first.recovery.getAppSessionState()),
    ).toBe("unverified");
    expect(readAuthRecord()).toMatchObject({
      state: "signed-in",
      token: firstToken,
    });
  },
);

it("keeps realtime reconnecting after a mint outage instead of reporting sign-out (see docs/auth.md I3)", async () => {
  const { harness, first } = await signedInTabs(
    () => import("../../voice/socket-ticket-client"),
  );
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = inspectFetch(input, init);
      requests.push(request);
      if (request.path === ticketPath)
        return Response.json(null, { status: 401 });
      if (request.path === mintPath)
        return Response.json(null, { status: 503 });
      throw new Error(`Unexpected request ${request.path}`);
    }),
  );
  const { fetchSocketProtocols } = first.features!;
  const { RealtimeSocket, CHAT_SOCKET_POLICY } =
    await import("../../realtime-socket");
  const authFailed = vi.fn();
  const failed = vi.fn();
  vi.useFakeTimers();
  const socket = new RealtimeSocket({
    label: "Test gateway",
    policy: CHAT_SOCKET_POLICY,
    decode: decodeChatGatewayServerFrame,
    acquireTicket: async (signal) => ({
      url: `ws://${window.location.host}/test-gateway`,
      protocols: await fetchSocketProtocols({ audience: "global" }, signal),
    }),
    hooks: { authFailed, ticketFailed: failed, message: () => {} },
  });
  try {
    harness.run("first", () => socket.connect());
    await harness.run("first", () => vi.advanceTimersByTimeAsync(4_000));
    expect(requests.slice(0, 3).map(({ path }) => path)).toEqual([
      ticketPath,
      mintPath,
      ticketPath,
    ]);
    expect(failed.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(authFailed).not.toHaveBeenCalled();
  } finally {
    socket.stop();
  }
});

it("suspends gateway and voice tickets during a pending logout", async () => {
  const { harness, first, second } = await signedInTabs(async () => ({}));
  const response = deferred<Response>();
  const started = deferred<void>();
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = inspectFetch(input, init);
      requests.push(request);
      if (request.path === "/api/auth/sign-out") {
        started.resolve();
        return response.promise;
      }
      return Response.json(null, { status: 503 });
    }),
  );
  const features = await harness.run("second", async () => ({
    ...(await import("@/stores/chat-gateway")),
    ...(await import("@/stores/chat-actions")),
    ...(await import("../../voice/gateways/voice-gateway")),
    ...(await import("../../voice/socket-ticket-client")),
    ...(await import("../../voice/voice-admission-client")),
  }));
  const { createChatActions, createChatGateway, VoiceGateway } = features;
  const read = () => initialState;
  const dispatch = () => {};
  const chat = createChatGateway(
    read,
    dispatch,
    createChatActions(read, dispatch),
  );
  const voice = new VoiceGateway();
  const logout = harness.run("first", () => first.signOut());
  try {
    await started.promise;
    harness.run("second", () => {
      chat.initGateway("user-first");
      voice.prepareVoice(
        "voice-room",
        (path) => `ws://${window.location.host}${path}`,
        {},
      );
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(requests.map(({ path, bearer }) => ({ path, bearer }))).toEqual([
      { path: "/api/auth/sign-out", bearer: firstToken },
    ]);
    expect(
      harness.run("second", () =>
        second.desktop.getStoredKovaAuthSessionToken(),
      ),
    ).toBeNull();
    expect(readAuthRecord()).toMatchObject({
      state: "signing-out",
      token: firstToken,
    });
  } finally {
    chat.disconnectGateway();
    voice.disconnect();
    response.resolve(Response.json({}));
    await logout;
  }
});

it("discards a late media pass and renews it for the replacement account", async () => {
  const { harness, first, second } = await signedInTabs(
    () => import("../../media-pass"),
  );
  const { ensureMediaPass } = first.features!;
  const response = deferred<Response>();
  const bearers: Array<string | null> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = inspectFetch(input, init);
      expect(request.path).toBe("/api/proxy-media");
      bearers.push(request.bearer);
      return request.bearer === firstToken
        ? response.promise
        : Response.json({ expiresIn: 3600 });
    }),
  );
  const oldPass = harness.run("first", () => ensureMediaPass());
  expect(bearers).toEqual([firstToken]);
  expect(
    await harness.run("second", () =>
      second.signIn(secondToken, "user-second"),
    ),
  ).toBe(true);
  response.resolve(Response.json({ expiresIn: 3600 }));
  await oldPass;
  await harness.run("first", () => ensureMediaPass());

  expect(bearers).toEqual([firstToken, secondToken]);
});

it("evicts a stalled prefetched voice admission and releases its join waiter", async () => {
  const { harness, first } = await signedInTabs(
    () => import("../../voice/voice-admission-client"),
  );
  const { prefetchVoiceAdmission, beginCallAdmission, takeVoiceSocketTicket } =
    first.features!;
  const pending = deferred<Response>();
  const fetchMock = vi.fn<typeof fetch>(() => pending.promise);
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
  const room = { roomSlug: "voice-room" };
  const settled = vi.fn();
  const joining = harness.run("first", () => {
    prefetchVoiceAdmission(room);
    beginCallAdmission(room);
    return takeVoiceSocketTicket(room, null).then(settled, settled);
  });
  try {
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toHaveBeenCalledOnce();
  } finally {
    pending.resolve(Response.json(null, { status: 503 }));
    await joining;
  }
});
