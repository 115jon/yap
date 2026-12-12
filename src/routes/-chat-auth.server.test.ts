import { isRedirect } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The route as the Worker runs it: no `window`, so beforeLoad is the server's.

const mocks = vi.hoisted(() => ({
  credentials: { authorization: null, cookie: null } as {
    authorization: string | null;
    cookie: string | null;
  },
  auth: vi.fn(async () => ({ userId: null as string | null })),
  preloads: vi.fn(async (): Promise<Record<string, string> | undefined> => ({
    Link: "</assets/chat.js>; rel=modulepreload",
  })),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
}));
vi.mock("@tanstack/react-start", () => ({
  // The handler, called directly: this is the server.
  createServerFn: () => ({ handler: (fn: unknown) => fn }),
}));
vi.mock("@/lib/kova-auth-server", () => ({
  auth: mocks.auth,
  requestCredentials: () => mocks.credentials,
}));
vi.mock("@/server/route-preloads", () => ({
  routePreloadHeaders: mocks.preloads,
}));
vi.mock("@/components/chat/ChatLayout", () => ({ ChatLayout: () => null }));
vi.mock("@/components/SplashScreen", () => ({ SplashScreen: () => null }));

import { Route as ChatRoute } from "./chat";

type Options = {
  beforeLoad: (ctx: {
    location: {
      pathname: string;
      search: Record<string, unknown>;
      searchStr: string;
      hash: string;
    };
  }) => Promise<Record<string, unknown>>;
  headers: (ctx: {
    match: { context: unknown };
    matches: { routeId: string }[];
  }) => Promise<Record<string, string> | undefined>;
  head: () => { meta: Record<string, string>[] };
};
const options = (ChatRoute as unknown as { options: Options }).options;

function load(searchStr = "") {
  return options.beforeLoad({
    location: { pathname: "/chat", search: {}, searchStr, hash: "" },
  });
}

async function redirectOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isRedirect(error)) return error;
    throw error;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  mocks.credentials = { authorization: null, cookie: null };
  mocks.auth.mockReset();
  mocks.auth.mockResolvedValue({ userId: null });
});

describe("/chat on the server", () => {
  it("(a) sends the shell, not a redirect, to a request with no credentials", async () => {
    const context = await load();

    expect(context).toEqual({ userId: null, deferAuth: true });
    // Nothing to look up, so Kova is never asked.
    expect(mocks.auth).not.toHaveBeenCalled();
    // No user and no server data ride in the context the page dehydrates.
    expect(Object.values(context).every((v) => v === null || v === true)).toBe(
      true,
    );

    const headers = await options.headers({
      match: { context },
      matches: [{ routeId: "/chat" }],
    });
    expect(headers).toMatchObject({
      Link: "</assets/chat.js>; rel=modulepreload",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    });
    expect(options.head().meta).toContainEqual({
      name: "robots",
      content: "noindex",
    });
  });

  it.each([
    ["a demo-session cookie", "ralph_demo_session=abc"],
    ["a connection link cookie", "__Host-yap_link_github=abc; theme=dark"],
    ["an edge bot cookie", "__cf_bm=abc; cf_clearance=def"],
    ["a session cookie with no value", "better-auth.session_token="],
    ["a lookalike cookie name", "x-better-auth.session_token=abc"],
  ])(
    "(a) sends the shell to a request whose only cookie is %s",
    async (_n, cookie) => {
      mocks.credentials = { authorization: null, cookie };

      expect(await load()).toEqual({ userId: null, deferAuth: true });
      expect(mocks.auth).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "a session cookie",
      { authorization: null, cookie: "a=b; better-auth.session_token=s" },
    ],
    [
      "a secure session cookie",
      { authorization: null, cookie: "__Secure-better-auth.session_token=s" },
    ],
    [
      "a session-data cookie",
      { authorization: null, cookie: "__cf_bm=x;better-auth.session_data=s" },
    ],
    ["an authorization header", { authorization: "Bearer x", cookie: null }],
  ])(
    "(b) redirects %s that Kova rejects to /sign-in, as before",
    async (_n, credentials) => {
      mocks.credentials = credentials;

      const redirect = await redirectOf(load("?c=1"));

      expect(redirect.options).toMatchObject({
        to: "/sign-in",
        search: { redirect_url: "/chat?c=1" },
      });
      expect(redirect.options).toHaveProperty("statusCode", 307);
      expect(mocks.auth).toHaveBeenCalledOnce();
    },
  );

  it("(c) lets a request with valid credentials through, with no deferral", async () => {
    mocks.credentials = { authorization: "Bearer ok", cookie: null };
    mocks.auth.mockResolvedValue({ userId: "user-1" });

    const context = await load();
    expect(context).toEqual({ userId: "user-1", deferAuth: false });

    // The usual headers: the preload Link, and no no-store added.
    const headers = await options.headers({
      match: { context },
      matches: [{ routeId: "/chat" }],
    });
    expect(headers).toEqual({ Link: "</assets/chat.js>; rel=modulepreload" });
  });

  it("keeps a sign-in code callback on its own path", async () => {
    expect(await load("?kova_auth_code=abc")).toMatchObject({
      userId: "oauth-callback",
    });
    expect(mocks.auth).not.toHaveBeenCalled();
  });
});
