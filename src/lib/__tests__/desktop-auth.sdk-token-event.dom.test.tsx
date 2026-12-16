// @vitest-environment jsdom

/**
 * The chat page's auth gate (useChatPageLogic) waits on the desktop token
 * event and no longer polls. That is only safe if a session the Kova SDK
 * mints always reaches the auth record and produces the event, and the event
 * only fires once the record holds the token. Boots the app's real auth
 * provider (the root layout's wiring, src/routes/__root.tsx), lets the SDK
 * mint an app session token, and checks the event fires after the record's
 * write. Only the network is faked.
 */

import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_token_event";
const TOKEN = "tok_minted_by_sdk";
const PK_KEY = `kova-auth:${PK}:session-token`;

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_token_event",
  KOVA_AUTH_URL: "https://auth.test",
  getKovaAuthUrl: () => "https://auth.test",
  getKovaAuthConfig: () => ({
    authUrl: "https://auth.test",
    publishableKey: "pk_live_token_event",
  }),
}));

import { AppAuthProvider } from "@/lib/app-auth-provider";
import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import { subscribeDesktopTokenChanges } from "@/lib/desktop-auth";

/** RootComponent's provider wiring. */
function RootShell() {
  return (
    <AppAuthProvider>
      <span />
    </AppAuthProvider>
  );
}

function json(body: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** A cookie session exists; the SDK mints the app's bearer token from it. */
const fetchMock = vi.fn((input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === `https://auth.test/api/pub/apps/${PK}/session-token`) {
    return json({ sessionToken: TOKEN, userId: "user-1" });
  }
  if (url.endsWith("/api/auth/get-session")) return json(null);
  return json(null, 404);
});

/** Records each event with the token the auth record held when it fired. */
function recordTokenEvents() {
  const events: { token: string | null; recorded: string | undefined }[] = [];
  const unsubscribe = subscribeDesktopTokenChanges((token) => {
    events.push({ token, recorded: readAuthState()?.token });
  });
  return { events, unsubscribe };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetAuthStateForTests();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("token event after the Kova SDK mints a session", () => {
  it("fires on the web", async () => {
    const { events, unsubscribe } = recordTokenEvents();

    render(<RootShell />);

    await waitFor(() =>
      expect(events).toContainEqual({ token: TOKEN, recorded: TOKEN }),
    );
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).endsWith(`/apps/${PK}/session-token`),
      ),
    ).toBe(true);
    unsubscribe();
  });

  it("fires on the web even when the slot already held the token", async () => {
    // A token an older build left in its slot is moved into the record on
    // start, and that still announces itself.
    localStorage.setItem(PK_KEY, TOKEN);
    const { events, unsubscribe } = recordTokenEvents();

    render(<RootShell />);

    await waitFor(() =>
      expect(events).toContainEqual({ token: TOKEN, recorded: TOKEN }),
    );
    unsubscribe();
  });
});
