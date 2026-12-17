// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_new",
}));

import { beginKovaAttempt, persistKovaToken } from "../auth-code-exchange";
import { readAuthState, resetAuthStateForTests } from "../auth-state";
import {
  clearDesktopAuthSession,
  clearStoredKovaAuthSessionToken,
  consumeAuthLogoutIntent,
  getDesktopAuthHandoffToken,
  getStoredKovaAuthSessionToken,
  initializeDesktopAuth as startDesktopAuth,
  setStoredKovaAuthSessionToken,
  subscribeDesktopTokenChanges,
} from "../desktop-auth";
import {
  rememberJoinedVoiceChannel,
  selectStandbyChannelIds,
} from "@/lib/voice/voice-standby-targets";

const CURRENT = "kova-auth:pk_live_new:session-token";
const OLD = "kova-auth:pk_dev_old:session-token";
const LEGACY_CURRENT = "ralph-auth:pk_live_new:session-token";
const LEGACY_OLD = "ralph-auth:pk_dev_old:session-token";

const stops: Array<() => void> = [];
function initializeDesktopAuth() {
  const stop = startDesktopAuth();
  if (stop) stops.push(stop);
}
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetAuthStateForTests();
});

// Until the first v2 record exists, a token an older build left under a
// publishable-key slot is read as the bearer; initializeDesktopAuth moves it
// into the record once. While the record is signed in, every slot holds its
// token, so older builds follow it.
describe("stored Kova session token", () => {
  it("prefers the current publishable key's token", () => {
    localStorage.setItem(CURRENT, "tok_current");
    localStorage.setItem(OLD, "tok_old");
    expect(getStoredKovaAuthSessionToken()).toBe("tok_current");
  });

  it("adopts a token left under another publishable key and announces it", async () => {
    localStorage.setItem(OLD, "tok_old");
    const listener = vi.fn();
    const unsubscribe = subscribeDesktopTokenChanges(listener);

    expect(getStoredKovaAuthSessionToken()).toBe("tok_old");
    initializeDesktopAuth();

    await vi.waitFor(() => expect(listener).toHaveBeenCalledWith("tok_old"));
    expect(readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_old",
    });
    expect(getStoredKovaAuthSessionToken()).toBe("tok_old");
    unsubscribe();
  });

  it("adopts ralph-auth keys, the current pk's first", async () => {
    localStorage.setItem(LEGACY_OLD, "tok_legacy_old");
    localStorage.setItem(LEGACY_CURRENT, "tok_legacy_current");
    expect(getStoredKovaAuthSessionToken()).toBe("tok_legacy_current");

    initializeDesktopAuth();

    await vi.waitFor(() => expect(readAuthState()).not.toBeNull());
    expect(readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_legacy_current",
    });
  });

  it("ignores keys that aren't session tokens", () => {
    localStorage.setItem("kova-auth:pk_dev_old:pending-state", "x");
    localStorage.setItem("session_token_backup", "x");
    expect(getStoredKovaAuthSessionToken()).toBeNull();
    initializeDesktopAuth();
    expect(readAuthState()).toBeNull();
    expect(localStorage.getItem(CURRENT)).toBeNull();
  });

  it("reaches the handoff token through adoption", () => {
    localStorage.setItem(OLD, "tok_old");
    expect(getDesktopAuthHandoffToken()).toBe("tok_old");
  });

  it("clears every publishable key's token on sign-out, so none is re-adopted", async () => {
    localStorage.setItem(CURRENT, "tok_current");
    localStorage.setItem(OLD, "tok_old");
    localStorage.setItem(LEGACY_OLD, "tok_legacy");
    initializeDesktopAuth();
    await vi.waitFor(() => expect(readAuthState()?.state).toBe("signed-in"));

    await clearDesktopAuthSession();

    expect(getDesktopAuthHandoffToken()).toBeNull();
    // The signed-out record decides: a later start adopts nothing.
    initializeDesktopAuth();
    expect(readAuthState()?.state).toBe("signed-out");
    expect(getDesktopAuthHandoffToken()).toBeNull();
  });

  it("points every slot at the record's token", async () => {
    localStorage.setItem(CURRENT, "tok_current");
    localStorage.setItem(OLD, "tok_old");
    localStorage.setItem(LEGACY_OLD, "tok_legacy");

    initializeDesktopAuth();

    await vi.waitFor(() =>
      expect(readAuthState()).toMatchObject({
        state: "signed-in",
        token: "tok_current",
      }),
    );
    for (const key of [CURRENT, OLD, LEGACY_OLD])
      expect(localStorage.getItem(key)).toBe("tok_current");
  });

  it("forgets the voice channels this browser last joined on sign-out", async () => {
    initializeDesktopAuth();
    await setStoredKovaAuthSessionToken("tok_record", "user-1");
    const member = { user_id: "other", connected: true };
    const standby = {
      serverId: "server",
      joinedChannelId: null,
      activeChannelId: "text",
      channels: [
        { id: "a", server_id: "server", channel_type: "voice" },
        { id: "c", server_id: "server", channel_type: "voice" },
      ],
      voiceChannelStates: { a: [member], c: [member] },
      user: { id: "user-1", username: "ada" },
    };
    rememberJoinedVoiceChannel("user-1", "server", "c");
    localStorage.setItem("ralph:voice-standby", "off");
    expect(selectStandbyChannelIds(standby)).toEqual(["c"]);

    await clearDesktopAuthSession();

    expect(localStorage.getItem("ralph:last-voice-channel:user-1:server")).toBe(
      null,
    );
    expect(localStorage.getItem("ralph:voice-standby")).toBe("off");
    expect(selectStandbyChannelIds(standby)).toEqual(["a"]);
  });

  it("points slots left beside a record that already exists at its token", async () => {
    await setStoredKovaAuthSessionToken("tok_record", "user-1");
    localStorage.setItem(OLD, "tok_old");
    localStorage.setItem(LEGACY_CURRENT, "tok_legacy");

    initializeDesktopAuth();

    // The mixed-build code loads off the boot path, then answers at once.
    await vi.waitFor(() =>
      expect(localStorage.getItem(OLD)).toBe("tok_record"),
    );
    expect(localStorage.getItem(LEGACY_CURRENT)).toBe("tok_record");
    expect(getStoredKovaAuthSessionToken()).toBe("tok_record");
  });

  it("leaves no token anywhere in storage after a migrated session signs out", async () => {
    localStorage.setItem(CURRENT, "tok_current");
    localStorage.setItem(LEGACY_OLD, "tok_legacy");
    initializeDesktopAuth();
    await vi.waitFor(() => expect(readAuthState()?.state).toBe("signed-in"));

    await clearDesktopAuthSession();

    const stored = [localStorage, sessionStorage].flatMap((area) =>
      Array.from({ length: area.length }, (_, index) => {
        const key = area.key(index)!;
        return `${key}=${area.getItem(key)}`;
      }),
    );
    expect(stored.filter((entry) => entry.includes("tok_"))).toEqual([]);
  });

  it("prefers a newly stored token to other keys' tokens", async () => {
    localStorage.setItem(OLD, "tok_old");
    await setStoredKovaAuthSessionToken("tok_new", "user-1");
    expect(getStoredKovaAuthSessionToken()).toBe("tok_new");
    await clearStoredKovaAuthSessionToken();
    expect(getStoredKovaAuthSessionToken()).toBeNull();
  });
});

// The SDK no longer writes a token slot of its own: its sessions reach the
// app through the persist / attemptStart hooks (src/lib/app-auth-provider).
describe("SDK sessions", () => {
  it("stores an SDK token in the auth record", async () => {
    const signal = await beginKovaAttempt("mint");
    expect(signal).toBeInstanceOf(AbortSignal);

    expect(
      await persistKovaToken("tok_sdk", {
        kind: "mint",
        signal: signal as AbortSignal,
        userId: "user-1",
      }),
    ).toBe(true);

    expect(getStoredKovaAuthSessionToken()).toBe("tok_sdk");
    expect(readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_sdk",
    });
  });

  it("keeps a signed-in token until a sign-out, which records the logout intent", async () => {
    await setStoredKovaAuthSessionToken("tok", "user-1");

    expect(getStoredKovaAuthSessionToken()).toBe("tok");
    expect(consumeAuthLogoutIntent()).toBe(false);

    await clearDesktopAuthSession();
    expect(getStoredKovaAuthSessionToken()).toBeNull();
    expect(consumeAuthLogoutIntent()).toBe(true);
  });
});

describe("token change announcements", () => {
  it("announces a token the SDK persisted", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDesktopTokenChanges(listener);
    const signal = await beginKovaAttempt("mint");

    await persistKovaToken("tok_sdk", {
      kind: "mint",
      signal: signal as AbortSignal,
      userId: "user-1",
    });

    expect(listener).toHaveBeenCalledWith("tok_sdk");
    unsubscribe();
  });

  it("announces a stored token even when the slot already holds it", async () => {
    localStorage.setItem(CURRENT, "tok_same");
    const listener = vi.fn();
    const unsubscribe = subscribeDesktopTokenChanges(listener);

    await setStoredKovaAuthSessionToken("tok_same", "user-1");

    expect(listener).toHaveBeenCalledWith("tok_same");
    expect(getStoredKovaAuthSessionToken()).toBe("tok_same");

    // And again once the record itself holds it.
    listener.mockClear();
    await setStoredKovaAuthSessionToken("tok_same", "user-1");
    expect(listener).toHaveBeenCalledWith("tok_same");
    unsubscribe();
  });
});
