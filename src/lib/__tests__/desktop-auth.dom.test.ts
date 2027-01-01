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
const RALPH_CURRENT = "ralph-auth:pk_live_new:session-token";
const RALPH_OLD = "ralph-auth:pk_dev_old:session-token";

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

// The record is the only place a bearer is read from. Slots that builds from
// before it left are dropped on start, so no bearer outlives its sign-out.
describe("stored Kova session token", () => {
  it("reads no bearer from slots left by builds before the record, and drops them", () => {
    localStorage.setItem(CURRENT, "tok_current");
    localStorage.setItem(OLD, "tok_old");
    localStorage.setItem(RALPH_CURRENT, "tok_ralph");
    localStorage.setItem("yap:logout-broadcast", String(Date.now()));
    localStorage.setItem("kova-auth:pk_dev_old:pending-state", "x");
    expect(getStoredKovaAuthSessionToken()).toBeNull();
    expect(getDesktopAuthHandoffToken()).toBeNull();

    initializeDesktopAuth();

    expect(readAuthState()).toBeNull();
    for (const key of [CURRENT, OLD, RALPH_CURRENT, "yap:logout-broadcast"])
      expect(localStorage.getItem(key)).toBeNull();
    expect(localStorage.getItem("kova-auth:pk_dev_old:pending-state")).toBe(
      "x",
    );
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

  it("leaves no token anywhere in storage after a session with old slots beside it signs out", async () => {
    await setStoredKovaAuthSessionToken("tok_record", "user-1");
    localStorage.setItem(CURRENT, "tok_record");
    localStorage.setItem(RALPH_OLD, "tok_ralph");
    initializeDesktopAuth();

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

  it("announces a stored token, and again when the same token is stored again", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDesktopTokenChanges(listener);

    await setStoredKovaAuthSessionToken("tok_same", "user-1");

    expect(listener).toHaveBeenCalledWith("tok_same");
    expect(getStoredKovaAuthSessionToken()).toBe("tok_same");

    listener.mockClear();
    await setStoredKovaAuthSessionToken("tok_same", "user-1");
    expect(listener).toHaveBeenCalledWith("tok_same");
    unsubscribe();
  });
});
