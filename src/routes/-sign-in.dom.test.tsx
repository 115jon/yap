// @vitest-environment jsdom

import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(async (_options: unknown) => undefined),
  search: {} as Record<string, unknown>,
  signInProps: null as Record<string, unknown> | null,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useSearch: () => mocks.search,
  }),
  useNavigate: () => mocks.navigate,
}));

vi.mock("@kova/react/sign-in", () => ({
  SignIn: (props: Record<string, unknown>) => {
    mocks.signInProps = props;
    return <div data-testid="sign-in-form" />;
  },
}));

vi.mock("@/lib/platform", () => ({
  getPublicWebUrl: () => "https://yap.115jon.com",
}));
vi.mock("@/components/SplashScreen", () => ({
  SplashScreen: () => <div data-testid="splash" />,
}));
vi.mock("@/components/auth/AuthSplitLayout", () => ({
  AuthSplitLayout: ({
    children,
    subtitle,
  }: {
    children: React.ReactNode;
    subtitle?: React.ReactNode;
  }) => (
    <div>
      {subtitle}
      {children}
    </div>
  ),
}));
vi.mock("@/components/auth/auth-card-appearance", () => ({
  AUTH_CARD_APPEARANCE: {},
}));

import {
  readAuthState,
  resetAuthStateForTests,
  transition,
} from "@/lib/auth-state";
import {
  acceptExplicitSignIn,
  getStoredKovaAuthSessionToken,
} from "@/lib/desktop-auth";
import { Route } from "./sign-in";

const routeOptions = (
  Route as unknown as {
    options: {
      component: React.FC;
      validateSearch: (search: Record<string, unknown>) => {
        redirect_url?: string;
      };
    };
  }
).options;
const SignInPage = routeOptions.component;

beforeEach(() => {
  mocks.navigate.mockClear();
  mocks.signInProps = null;
  localStorage.clear();
  resetAuthStateForTests();
});

/** The session the sign-in stored (the page redirects once one exists). */
async function signedIn() {
  expect(await acceptExplicitSignIn("tok_app", "user_1")).toBe(true);
}

describe("/sign-in after signing in", () => {
  it("returns to /activate with its code (href, so the query survives)", async () => {
    mocks.search = { redirect_url: "/activate?code=ABCD-EFGH" };
    await signedIn();
    render(<SignInPage />);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        href: "/activate?code=ABCD-EFGH",
        replace: true,
      }),
    );
    expect(getStoredKovaAuthSessionToken()).toBe("tok_app");
  });

  it("returns a guest to the room they signed in from", async () => {
    mocks.search = { redirect_url: "/room/standup" };
    await signedIn();
    render(<SignInPage />);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        href: "/room/standup",
        replace: true,
      }),
    );
  });

  it("ignores a redirect_url that leaves the app", async () => {
    mocks.search = { redirect_url: "//evil.example/room/standup" };
    await signedIn();
    render(<SignInPage />);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        href: "/chat",
        replace: true,
      }),
    );
  });

  it("goes to /chat without a redirect_url", async () => {
    mocks.search = {};
    await signedIn();
    render(<SignInPage />);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        href: "/chat",
        replace: true,
      }),
    );
  });
});

describe("/sign-in reached from /activate", () => {
  it("says a device is waiting and shows its code", () => {
    mocks.search = { redirect_url: "/activate?code=ABCD-EFGH" };
    render(<SignInPage />);
    expect(
      screen.getByText("A device is waiting to sign in"),
    ).toBeInTheDocument();
    expect(screen.getByText("ABCD-EFGH")).toBeInTheDocument();
  });

  it("stays generic for other return targets", async () => {
    mocks.search = { redirect_url: "/chat" };
    render(<SignInPage />);
    expect(screen.queryByText("A device is waiting to sign in")).toBeNull();
    expect(await screen.findByTestId("sign-in-form")).toBeInTheDocument();
  });
});

describe("/sign-in search params", () => {
  it("adds nothing to a bare /sign-in (the server would redirect to it)", () => {
    expect(routeOptions.validateSearch({})).toEqual({});
  });

  it("keeps every auth param as the URL gave it", () => {
    const given = {
      redirect_url: "/room/standup",
      kova_auth_code: "abc123",
      ralph_auth_code: 123456,
      error: "oauth",
      kova_auth_error: "access_denied",
      auth_failed: true,
    };
    expect(routeOptions.validateSearch(given)).toEqual(given);
    expect(routeOptions.validateSearch({ auth_failed: "true" })).toEqual({
      auth_failed: true,
    });
    expect(routeOptions.validateSearch({ auth_failed: "false" })).toEqual({});
  });

  it("says a sign-in failed when the URL does", async () => {
    mocks.search = { auth_failed: true };
    render(<SignInPage />);
    expect(
      await screen.findByText(
        "Sign-in failed. Start a new sign-in to continue.",
      ),
    ).toBeInTheDocument();
  });

  it("says nothing failed on a bare /sign-in", async () => {
    mocks.search = {};
    render(<SignInPage />);
    await screen.findByTestId("sign-in-form");
    expect(
      screen.queryByText("Sign-in failed. Start a new sign-in to continue."),
    ).toBeNull();
  });
});

describe("/sign-in reached from a guest room", () => {
  it("keeps redirect_url in the search params", () => {
    expect(
      routeOptions.validateSearch({ redirect_url: "/room/standup" }),
    ).toMatchObject({ redirect_url: "/room/standup" });
  });

  it("carries the room through the OAuth round trip", async () => {
    mocks.search = { redirect_url: "/room/standup" };
    render(<SignInPage />);
    await screen.findByTestId("sign-in-form");
    // Kova sends the user back to this URL after Google; /sign-in then reads
    // redirect_url again and finishes the redirect above.
    expect(mocks.signInProps?.afterSignInUrl).toBe(
      "/sign-in?redirect_url=%2Froom%2Fstandup",
    );
    expect(mocks.signInProps?.signUpUrl).toBe(
      "/sign-up?redirect_url=%2Froom%2Fstandup",
    );
  });
});

describe("/sign-in after a sign-out", () => {
  const originalLocation = window.location;
  const replace = vi.fn();

  beforeEach(() => {
    replace.mockReset();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, replace },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  // The chat sends a signed-out tab here with location.replace (I10); this
  // page must not send it anywhere again.
  it("stays on the form with a signed-out record: no loop back to the chat", async () => {
    mocks.search = {};
    await signedIn();
    const record = readAuthState()!;
    expect(
      (
        await transition(record.rev, {
          state: "signed-out",
          cause: "signed-out",
        })
      ).ok,
    ).toBe(true);

    render(<SignInPage />);
    expect(await screen.findByTestId("sign-in-form")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(getStoredKovaAuthSessionToken()).toBeNull();
  });
});
