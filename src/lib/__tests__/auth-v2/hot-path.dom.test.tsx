// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { KovaAuthProvider, useAuth } from "@kova/react";
import { afterEach, expect, it, vi } from "vitest";
import { chatReducer, initialState } from "../../chat-reducer";
import {
  firstToken,
  inspectFetch,
  loadAuthTab,
  publishableKey,
} from "./legacy-baseline";
import { installTwoTabs } from "./two-tabs";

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
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const userId = "user-first";
function SessionProbe() {
  const { userId, isLoaded } = useAuth();
  return <output>{isLoaded ? userId : "Loading"}</output>;
}

it("healthy boot, bootstrap, send, grant and reconnect use the baseline request sequence", async () => {
  const harness = installTwoTabs();
  const tab = await loadAuthTab(harness, "first", async () => ({
    ...(await import("@/stores/chat-actions")),
    ...(await import("../../media-grant")),
    ...(await import("../../voice/socket-ticket-client")),
  }));
  expect(await harness.run("first", () => tab.signIn(firstToken, userId))).toBe(
    true,
  );
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = inspectFetch(input, init);
      requests.push(request);
      switch (request.path) {
        case "/auth/appearance":
          return Response.json({ enabledProviders: [] });
        case "/api/auth/get-session":
          return Response.json({
            session: { id: "session", token: firstToken, userId },
            user: { id: userId },
          });
        case "/api/bootstrap":
          return Response.json({
            me: { id: userId, username: "member" },
            servers: [],
            readStates: { read_states: [], last_messages: [] },
            dms: [],
            friends: [],
            notifySettings: { settings: [] },
            channelsByServer: {},
          });
        case "/api/channels/channel/messages":
          return Response.json(
            { id: "message", channel_id: "channel" },
            { status: 201 },
          );
        case "/api/media/grant":
          return Response.json({
            userId,
            key: "grant",
            expiresAt: Date.now() + 3_600_000,
          });
        case "/api/voice/socket-ticket":
          return Response.json({ ticket: "reconnected" });
        default:
          throw new Error(`Unexpected request ${request.path}`);
      }
    }),
  );
  const gate = await harness.run(
    "first",
    () => import("../../auth-code-exchange"),
  );
  const provider = harness.run("first", () =>
    render(
      <KovaAuthProvider
        authUrl={window.location.origin}
        publishableKey={publishableKey}
        initialSessionToken={firstToken}
        persist={gate.persistKovaToken}
        attemptStart={gate.beginKovaAttempt}
      >
        <SessionProbe />
      </KovaAuthProvider>,
    ),
  );
  try {
    await screen.findByText(userId);
    expect(requests.map(({ path }) => path)).toEqual([
      "/auth/appearance",
      "/api/auth/get-session",
    ]);

    let state = initialState;
    const {
      createChatActions,
      ensureMediaGrant,
      fetchSocketProtocols,
      resetMediaGrantForTests,
    } = tab.features!;
    const actions = harness.run("first", () =>
      createChatActions(
        () => state,
        (action) => {
          state = chatReducer(state, action);
        },
      ),
    );
    await harness.run("first", () =>
      actions.bootstrapChat({
        includeNotifications: false,
        expectedUserId: userId,
        startup: { serverId: "@me", channelId: null },
      }),
    );
    expect(state.user?.id).toBe(userId);
    await harness.run("first", () => actions.sendMessage("channel", "hello"));
    await expect(
      harness.run("first", () => ensureMediaGrant()),
    ).resolves.toMatchObject({ userId });
    await expect(
      harness.run("first", () => fetchSocketProtocols({ audience: "global" })),
    ).resolves.toContain("ralph.ticket.reconnected");
    resetMediaGrantForTests();

    expect(
      requests.map(({ method, path, bearer }) => [method, path, bearer]),
    ).toEqual([
      ["GET", "/auth/appearance", null],
      ["GET", "/api/auth/get-session", firstToken],
      ["GET", "/api/bootstrap", firstToken],
      ["POST", "/api/channels/channel/messages", firstToken],
      ["POST", "/api/media/grant", firstToken],
      ["POST", "/api/voice/socket-ticket", firstToken],
    ]);
  } finally {
    provider.unmount();
  }
});
