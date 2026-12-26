// @vitest-environment jsdom

import { render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The route in the browser: after hydration of a credential-less server
// response, which carries `deferAuth` and which the client does not re-run
// beforeLoad for.

const mocks = vi.hoisted(() => ({
  context: { userId: null, deferAuth: true } as {
    userId: string | null;
    deferAuth: boolean;
  },
  navigate: vi.fn(async (_options: unknown) => undefined),
  location: { pathname: "/chat", searchStr: "?c=1", hash: "" },
  token: null as string | null,
  tokenError: null as Error | null,
  primeMediaGrant: vi.fn(async () => undefined),
  layoutMounted: vi.fn(),
  layoutUnmounted: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useRouteContext: () => mocks.context,
  }),
  useNavigate: () => mocks.navigate,
  useRouter: () => ({ state: { location: mocks.location } }),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({ handler: (fn: unknown) => fn }),
}));
vi.mock("@/lib/desktop-auth", () => ({
  getStoredKovaAuthSessionToken: () => {
    if (mocks.tokenError) throw mocks.tokenError;
    return mocks.token;
  },
}));
vi.mock("@/lib/media-grant", () => ({
  primeMediaGrant: mocks.primeMediaGrant,
}));
vi.mock("@/lib/kova-auth-server", () => ({}));
vi.mock("@/server/route-preloads", () => ({
  routePreloadHeaders: async () => undefined,
}));
vi.mock("@/components/chat/ChatLayout", () => ({
  ChatLayout: ({ userId }: { userId: string }) => {
    useEffect(() => {
      mocks.layoutMounted();
      return () => mocks.layoutUnmounted();
    }, []);
    return <div data-testid="chat">{userId}</div>;
  },
}));
vi.mock("@/components/SplashScreen", () => ({
  SplashScreen: () => <div data-testid="splash" />,
}));

import { Route } from "./chat";
import {
  chatSignInRedirect,
  DEFERRED_CHAT_AUTH_TIMEOUT_MS,
} from "@/lib/chat-entry";
import { sanitizeRedirectUrl } from "@/lib/auth-route-urls";

const ChatRoute = (
  Route as unknown as { options: { component: () => unknown } }
).options.component as () => React.ReactElement;

beforeEach(() => {
  mocks.context = { userId: null, deferAuth: true };
  mocks.token = null;
  mocks.tokenError = null;
  mocks.location = { pathname: "/chat", searchStr: "?c=1", hash: "#x" };
  mocks.navigate.mockClear();
  mocks.primeMediaGrant.mockReset();
  mocks.primeMediaGrant.mockResolvedValue(undefined);
  mocks.layoutMounted.mockClear();
  mocks.layoutUnmounted.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("/chat after a credential-less server response", () => {
  it("(d) with no stored token, goes to /sign-in with the location to come back to", async () => {
    render(<ChatRoute />);

    // Splash while it checks; never the chat chrome.
    expect(screen.getByTestId("splash")).toBeInTheDocument();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledOnce());
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/sign-in",
      search: { redirect_url: "/chat?c=1#x" },
      replace: true,
    });
    expect(screen.queryByTestId("chat")).toBeNull();
    expect(mocks.primeMediaGrant).not.toHaveBeenCalled();
  });

  it("with a stored token, keeps the splash until the media grant is ready, then shows chat", async () => {
    mocks.token = "tok";
    let release: () => void = () => {};
    mocks.primeMediaGrant.mockImplementationOnce(
      () =>
        new Promise<undefined>(
          (resolve) => (release = () => resolve(undefined)),
        ),
    );

    render(<ChatRoute />);
    await waitFor(() => expect(mocks.primeMediaGrant).toHaveBeenCalled());
    expect(screen.getByTestId("splash")).toBeInTheDocument();
    expect(screen.queryByTestId("chat")).toBeNull();

    release();
    expect(await screen.findByTestId("chat")).toHaveTextContent("web");
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("still shows chat when the media grant cannot be primed", async () => {
    mocks.token = "tok";
    mocks.primeMediaGrant.mockRejectedValueOnce(new Error("grant failed"));

    render(<ChatRoute />);

    expect(await screen.findByTestId("chat")).toHaveTextContent("web");
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("goes to /sign-in when the stored token cannot be read", async () => {
    mocks.tokenError = new Error("storage denied");

    render(<ChatRoute />);

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledOnce());
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/sign-in",
      search: { redirect_url: "/chat?c=1#x" },
      replace: true,
    });
    expect(screen.queryByTestId("chat")).toBeNull();
  });

  it("goes to /sign-in once when the check never settles, and ignores it settling later", async () => {
    vi.useFakeTimers();
    mocks.token = "tok";
    let release: () => void = () => {};
    mocks.primeMediaGrant.mockImplementationOnce(
      () =>
        new Promise<undefined>(
          (resolve) => (release = () => resolve(undefined)),
        ),
    );

    render(<ChatRoute />);
    await vi.advanceTimersByTimeAsync(DEFERRED_CHAT_AUTH_TIMEOUT_MS - 1);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByTestId("splash")).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.navigate).toHaveBeenCalledOnce();
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/sign-in",
      search: { redirect_url: "/chat?c=1#x" },
      replace: true,
    });

    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.navigate).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("chat")).toBeNull();
  });

  it("does not time out or navigate once it is unmounted", async () => {
    vi.useFakeTimers();
    mocks.token = "tok";
    mocks.primeMediaGrant.mockImplementationOnce(() => new Promise(() => {}));

    const { unmount } = render(<ChatRoute />);
    unmount();
    await vi.advanceTimersByTimeAsync(DEFERRED_CHAT_AUTH_TIMEOUT_MS * 2);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("shows chat at once when the server already vouched for the user", () => {
    mocks.context = { userId: "user-1", deferAuth: false };
    render(<ChatRoute />);
    expect(screen.getByTestId("chat")).toHaveTextContent("user-1");
  });
});

describe("/chat when the route context changes under a mounted shell", () => {
  it("keeps the chat layout mounted when the deferred context becomes a signed-in one", async () => {
    mocks.token = "tok";
    const { rerender } = render(<ChatRoute />);
    expect(await screen.findByTestId("chat")).toHaveTextContent("web");
    await waitFor(() => expect(mocks.layoutMounted).toHaveBeenCalledTimes(1));

    // The client reruns beforeLoad and finds the stored token.
    mocks.context = { userId: "web", deferAuth: false };
    rerender(<ChatRoute />);

    expect(screen.getByTestId("chat")).toHaveTextContent("web");
    expect(mocks.layoutMounted).toHaveBeenCalledTimes(1);
    expect(mocks.layoutUnmounted).not.toHaveBeenCalled();
  });

  it("keeps it mounted when the context flips while the check is still out", async () => {
    mocks.token = "tok";
    let release: () => void = () => {};
    mocks.primeMediaGrant.mockImplementationOnce(
      () =>
        new Promise<undefined>(
          (resolve) => (release = () => resolve(undefined)),
        ),
    );
    const { rerender } = render(<ChatRoute />);
    await waitFor(() => expect(mocks.primeMediaGrant).toHaveBeenCalled());
    expect(screen.getByTestId("splash")).toBeInTheDocument();

    mocks.context = { userId: "web", deferAuth: false };
    rerender(<ChatRoute />);
    expect(screen.getByTestId("chat")).toHaveTextContent("web");

    // The check that was out when the context flipped ends quietly.
    release();
    await Promise.resolve();
    expect(screen.getByTestId("chat")).toBeInTheDocument();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.layoutMounted).toHaveBeenCalledTimes(1);
    expect(mocks.layoutUnmounted).not.toHaveBeenCalled();
  });
});

describe("the sign-in redirect_url", () => {
  it.each([
    ["//evil.example/x", ""],
    ["//evil.example", "?a=1"],
    ["/\\evil.example", ""],
    ["https://evil.example/chat", ""],
    ["javascript:alert(1)", ""],
    ["/chat\n/evil", ""],
  ])("(d) neutralizes a hostile location %s%s", (pathname, searchStr) => {
    const url = chatSignInRedirect({ pathname, searchStr, hash: "" });
    expect(url).toBe("/chat");
    // What /sign-in does with it afterwards agrees.
    expect(sanitizeRedirectUrl(url, [])).toBe("/chat");
  });

  it("keeps a same-origin chat path, query and hash", () => {
    expect(
      chatSignInRedirect({
        pathname: "/chat/server/channel",
        searchStr: "q=1",
        hash: "m1",
      }),
    ).toBe("/chat/server/channel?q=1#m1");
  });
});
