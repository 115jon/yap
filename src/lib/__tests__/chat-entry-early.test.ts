import { beforeEach, describe, expect, it, vi } from "vitest";

const primeMediaGrant = vi.fn(() => Promise.resolve());
const getStoredKovaAuthSessionToken = vi.fn<() => string | null>(() => "tok");

vi.mock("@/lib/media-grant", () => ({ primeMediaGrant }));
vi.mock("@/lib/desktop-auth", () => ({ getStoredKovaAuthSessionToken }));

const { isSignedInChatEntry, primeChatEntryEarly } =
  await import("@/lib/chat-entry");

const at = (pathname: string, search = "") => ({ pathname, search });

describe("isSignedInChatEntry", () => {
  it("is every /chat page", () => {
    expect(isSignedInChatEntry(at("/chat"))).toBe(true);
    expect(isSignedInChatEntry(at("/chat/@me"))).toBe(true);
    expect(isSignedInChatEntry(at("/chat/s1/c1", "?m=2"))).toBe(true);
  });

  it("is not another page, or one that only starts like /chat", () => {
    expect(isSignedInChatEntry(at("/"))).toBe(false);
    expect(isSignedInChatEntry(at("/sign-in"))).toBe(false);
    expect(isSignedInChatEntry(at("/chatter"))).toBe(false);
  });

  it("is not an OAuth return, which signs in with its code", () => {
    expect(isSignedInChatEntry(at("/chat", "?kova_auth_code=x"))).toBe(false);
    expect(isSignedInChatEntry(at("/chat/s/c", "?a=1&ralph_auth_code=x"))).toBe(
      false,
    );
  });
});

describe("primeChatEntryEarly", () => {
  beforeEach(() => {
    primeMediaGrant.mockClear();
    getStoredKovaAuthSessionToken.mockReset();
    getStoredKovaAuthSessionToken.mockReturnValue("tok");
  });

  it("asks for the media grant on a signed-in /chat load", () => {
    primeChatEntryEarly(at("/chat/s1/c1"));
    expect(primeMediaGrant).toHaveBeenCalledTimes(1);
  });

  it("does nothing without a stored session", () => {
    getStoredKovaAuthSessionToken.mockReturnValue(null);
    primeChatEntryEarly(at("/chat"));
    expect(primeMediaGrant).not.toHaveBeenCalled();
  });

  it("does nothing when the stored session cannot be read", () => {
    getStoredKovaAuthSessionToken.mockImplementation(() => {
      throw new Error("storage blocked");
    });
    expect(() => primeChatEntryEarly(at("/chat"))).not.toThrow();
    expect(primeMediaGrant).not.toHaveBeenCalled();
  });

  it("does nothing off /chat or on an OAuth return", () => {
    primeChatEntryEarly(at("/"));
    primeChatEntryEarly(at("/chat", "?kova_auth_code=x"));
    expect(primeMediaGrant).not.toHaveBeenCalled();
  });

  it("swallows a failed grant", async () => {
    primeMediaGrant.mockReturnValueOnce(Promise.reject(new Error("down")));
    primeChatEntryEarly(at("/chat"));
    await Promise.resolve();
    expect(primeMediaGrant).toHaveBeenCalledTimes(1);
  });
});
