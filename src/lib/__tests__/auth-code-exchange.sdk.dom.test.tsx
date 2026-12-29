// @vitest-environment jsdom

/**
 * First sign-in on yap.115jon.com (2026-11-03): Google bounced back to
 * /sign-in with `kova_auth_code`, the SDK traded it for an app token, and
 * the app still said "Your session expired" until a reload.
 *
 * The SDK renders once with the new token and the old, tokenless
 * get-session answer (no user). Session recovery took that as Kova refusing
 * the fresh token and minted from the auth-domain cookie, which is
 * cross-site from Yap and answers 401, so the state went "signed-out".
 *
 * Boots the app's real auth provider (the root layout's wiring); only the
 * network is faked.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PK = "pk_live_code_exchange";
const MINT_URL = `https://auth.test/api/pub/apps/${PK}/session-token`;

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_code_exchange",
  getKovaAuthUrl: () => "https://auth.test",
  getKovaAuthConfig: () => ({
    authUrl: "https://auth.test",
    publishableKey: "pk_live_code_exchange",
  }),
}));

import { useAppSessionRecovery } from "@/hooks/useAppSessionRecovery";
import { AppAuthProvider } from "@/lib/app-auth-provider";
import {
  getAppSessionState,
  getSignedOutCause,
  noteVerifiedAppSession,
  recoverAppSession,
  resetAppSessionRecoveryForTests,
  useAppSessionState,
} from "@/lib/app-session-recovery";
import {
  beginAuthCodeExchangeForTests,
  beginKovaAttempt,
  getAuthExchangeStatus,
  isAuthCodeExchangePending,
  persistKovaToken,
  resetAuthCodeExchangeForTests,
} from "@/lib/auth-code-exchange";
import {
  readAuthState,
  resetAuthStateForTests,
  transition,
} from "@/lib/auth-state";
import {
  acceptExplicitSignIn,
  getStoredKovaAuthSessionToken,
} from "@/lib/desktop-auth";
import { useAuth, useKovaAuth, useSignIn, useSignUp } from "@kova/react";

function Probe() {
  useAppSessionRecovery();
  const { isLoaded, userId } = useAuth();
  const state = useAppSessionState();
  return (
    <output data-testid="probe">
      {state}:{isLoaded ? (userId ?? "none") : "…"}
    </output>
  );
}

/** RootComponent's provider wiring (src/routes/__root.tsx). */
function RootShell() {
  return (
    <AppAuthProvider>
      <Probe />
    </AppAuthProvider>
  );
}

let releaseExchange: () => void = () => {};
/** The exchange's server is down. */
let exchangeFails = false;
/** The exchange answers without a token. */
let exchangeBlank = false;
/** The Kova cookie is cross-site from Yap: no cookie session to mint from. */
const noCookie = () => Response.json({}, { status: 401 });
let mintAnswer = noCookie;
/** The accounts behind the bearers the auth service knows. */
const accounts = new Map([
  ["tok_new", "user-1"],
  ["tok_live", "user-1"],
  ["tok_other", "user-2"],
]);

function bearerOf(input: RequestInfo | URL, init?: RequestInit) {
  const headers =
    input instanceof Request ? input.headers : new Headers(init?.headers);
  return headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
}

const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/exchange-code")) {
      if (exchangeFails) return Response.json(null, { status: 503 });
      if (exchangeBlank) return Response.json({});
      await new Promise<void>((resolve) => {
        releaseExchange = resolve;
      });
      // Kova names the account behind every bearer it hands out.
      return Response.json({ sessionToken: "tok_new", userId: "user-1" });
    }
    if (url === MINT_URL) return mintAnswer();
    if (url.includes("/api/auth/get-session")) {
      const token = bearerOf(input, init);
      const userId = token ? accounts.get(token) : undefined;
      return userId
        ? Response.json({
            session: { id: "s1", token, userId },
            user: { id: userId, name: "Jon", email: "jon@test" },
          })
        : Response.json(null);
    }
    return Response.json(null, { status: 404 });
  },
);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetAuthStateForTests();
  resetAppSessionRecoveryForTests();
  resetAuthCodeExchangeForTests();
  exchangeFails = false;
  exchangeBlank = false;
  mintAnswer = noCookie;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  resetAuthCodeExchangeForTests();
  vi.unstubAllGlobals();
});

function mintCalls() {
  return fetchMock.mock.calls.filter(
    ([input]) =>
      String(input instanceof Request ? input.url : input) === MINT_URL,
  );
}

/** What the SDK records before it leaves for the provider. */
async function leaveForProvider(state: string) {
  expect(await beginKovaAttempt("outbound", state)).toBeInstanceOf(AbortSignal);
}

describe("blank answers", () => {
  it("shows an invalid code, settles failed and never retries it", async () => {
    exchangeBlank = true;
    sentStates("st1");
    await leaveForProvider("st1");

    await returnWithCode("st1");

    await waitFor(() =>
      expect(screen.getByTestId("error")).toHaveTextContent("INVALID_CODE"),
    );
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    expect(getStoredKovaAuthSessionToken()).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(exchangeCalls()).toHaveLength(1);
  });
  it("leave the record as it was: a code the server cannot trade, and a mint with nothing in it", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    exchangeBlank = true;
    sentStates("st1");
    await leaveForProvider("st1");
    const before = readAuthState()!;

    await returnWithCode("st1");
    await waitFor(() =>
      expect(screen.getByTestId("error")).toHaveTextContent("INVALID_CODE"),
    );
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    mintAnswer = () => Response.json({});
    await act(async () => {
      expect(await recoverAppSession("tok_live")).toBeNull();
    });

    expect(mintCalls()).toHaveLength(1);
    expect(getAppSessionState()).toBe("unverified");
    expect(readAuthState()).toMatchObject({
      state: "signed-in",
      token: "tok_live",
      userId: "user-1",
      epoch: before.epoch ?? before.rev,
    });
  });
});

describe("the session store", () => {
  it("sets the global that src/test/setup-dom.ts waits for", async () => {
    render(<RootShell />);
    await waitFor(() =>
      expect(Symbol.for("better-auth:broadcast-channel") in globalThis).toBe(
        true,
      ),
    );
  });
});

describe("first sign-in with a Kova code", () => {
  it("lands signed in, not 'session expired', when the cookie mint fails", async () => {
    localStorage.setItem(
      `kova-auth:${PK}:pending-states`,
      JSON.stringify([{ state: "st1", createdAt: Date.now() }]),
    );
    await leaveForProvider("st1");
    window.history.replaceState(
      {},
      "",
      "/sign-in?redirect_url=%2Fchat&kova_auth_code=code1&state=st1",
    );
    beginAuthCodeExchangeForTests();

    render(<RootShell />);
    // The exchange is out; the cookie mint is not attempted for a return
    // that carries a code, and nothing says the session expired.
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input instanceof Request ? input.url : input).endsWith(
            "/exchange-code",
          ),
        ),
      ).toBe(true),
    );
    expect(mintCalls()).toHaveLength(0);
    expect(getSignedOutCause()).not.toBe("expired");
    expect(isAuthCodeExchangePending()).toBe(true);
    act(() => releaseExchange());

    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("active:user-1"),
    );
    expect(getStoredKovaAuthSessionToken()).toBe("tok_new");
    expect(isAuthCodeExchangePending()).toBe(false);
  });
});

describe("an exchange answer the record moved past", () => {
  /** Bearers whose server sessions were ended. */
  function revokedBearers() {
    return fetchMock.mock.calls.flatMap(([input, init]) =>
      String(input instanceof Request ? input.url : input).endsWith(
        "/api/auth/sign-out",
      )
        ? [bearerOf(input, init)]
        : [],
    );
  }

  it("is kept when only the same account's expiry was renewed meanwhile", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    sentStates("st1");
    await leaveForProvider("st1");
    await returnWithCode("st1");
    await waitFor(() => expect(exchangeCalls()).toHaveLength(1));

    // A renewed expiry moves the record's rev but keeps its account.
    await act(async () => {
      await noteVerifiedAppSession(
        "tok_live",
        "user-1",
        Date.now() + 3_600_000,
      );
    });
    await act(async () => releaseExchange());

    await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
    expect(getStoredKovaAuthSessionToken()).toBe("tok_new");
    expect(revokedBearers()).toEqual([]);
  });

  it("is kept when the same account's expiry was renewed between leaving and returning", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    sentStates("st1");
    await leaveForProvider("st1");
    await act(async () => {
      await noteVerifiedAppSession(
        "tok_live",
        "user-1",
        Date.now() + 3_600_000,
      );
    });

    await returnWithCode("st1");
    await waitFor(() => expect(exchangeCalls()).toHaveLength(1));
    await act(async () => releaseExchange());

    await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
    expect(getStoredKovaAuthSessionToken()).toBe("tok_new");
    expect(revokedBearers()).toEqual([]);
  });

  /** The cookie mints a session for `userId` while the sign-in is out. */
  async function recoveryMintBetween(userId: string) {
    mintAnswer = () =>
      Response.json({
        sessionToken: "tok_minted",
        userId,
        expiresAt: Date.now() + 3_600_000,
      });
    await act(async () => {
      expect(await recoverAppSession("tok_live")).toBe("tok_minted");
    });
    expect(mintCalls()).toHaveLength(1);
  }

  it("is kept when a recovery mint for the same account landed between leaving and returning", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    sentStates("st1");
    await leaveForProvider("st1");
    await recoveryMintBetween("user-1");

    await returnWithCode("st1");
    await waitFor(() => expect(exchangeCalls()).toHaveLength(1));
    await act(async () => releaseExchange());

    await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
    expect(getStoredKovaAuthSessionToken()).toBe("tok_new");
    expect(revokedBearers()).toEqual([]);
  });

  it("is refused before the code is spent when a recovery mint for another account landed between leaving and returning", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    sentStates("st1");
    await leaveForProvider("st1");
    await recoveryMintBetween("user-2");

    await returnWithCode("st1");

    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    expect(exchangeCalls()).toHaveLength(0);
    expect(getStoredKovaAuthSessionToken()).toBe("tok_minted");
  });

  it("is refused before the code is spent when another account signed in between leaving and returning", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    sentStates("st1");
    await leaveForProvider("st1");
    expect(await acceptExplicitSignIn("tok_other", "user-2")).toBe(true);

    await returnWithCode("st1");

    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    expect(exchangeCalls()).toHaveLength(0);
    expect(getStoredKovaAuthSessionToken()).toBe("tok_other");
  });

  it("fails when another account signed in meanwhile over a session it began from", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    sentStates("st1");
    await leaveForProvider("st1");
    await returnWithCode("st1");
    await waitFor(() => expect(exchangeCalls()).toHaveLength(1));

    await act(async () => {
      expect(await acceptExplicitSignIn("tok_other", "user-2")).toBe(true);
    });
    await act(async () => releaseExchange());

    // The token that is stored is not this exchange's: it did not succeed.
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    expect(getStoredKovaAuthSessionToken()).toBe("tok_other");
  });
});

describe("session recovery during a code exchange", () => {
  it("waits for the exchange's token instead of minting", async () => {
    await leaveForProvider("st1");
    beginAuthCodeExchangeForTests();
    const recovered = recoverAppSession(null);

    const signal = await beginKovaAttempt("exchange", "st1");
    expect(signal).toBeInstanceOf(AbortSignal);
    await act(async () => {
      expect(
        await persistKovaToken("tok_new", {
          kind: "exchange",
          signal: signal as AbortSignal,
          userId: "user-1",
        }),
      ).toBe(true);
    });

    await expect(recovered).resolves.toBe("tok_new");
    expect(mintCalls()).toHaveLength(0);
  });

  it("does not sign out when a usable token lands while the mint is out", async () => {
    fetchMock.mockImplementationOnce(async () => {
      await acceptExplicitSignIn("tok_new", "user-1");
      return Response.json({}, { status: 401 });
    });
    const recovered = await recoverAppSession(null);
    expect(getStoredKovaAuthSessionToken()).toBe("tok_new");
    expect(getAppSessionState()).toBe("active");
    expect(recovered).toBe("tok_new");
  });
});

function ErrorProbe() {
  useAppSessionRecovery();
  return <output data-testid="error">{useKovaAuth().authError}</output>;
}

/** The provider sends the browser back with the code for `state`. */
async function returnWithCode(state: string) {
  window.history.replaceState(
    {},
    "",
    `/sign-in?redirect_url=%2Fchat&kova_auth_code=code1&state=${state}`,
  );
  beginAuthCodeExchangeForTests();
  render(
    <AppAuthProvider>
      <ErrorProbe />
    </AppAuthProvider>,
  );
}

/** The SDK's own record of the states it sent out. */
function sentStates(...states: string[]) {
  localStorage.setItem(
    `kova-auth:${PK}:pending-states`,
    JSON.stringify(states.map((state) => ({ state, createdAt: Date.now() }))),
  );
}

function exchangeCalls() {
  return fetchMock.mock.calls.filter(([input]) =>
    String(input instanceof Request ? input.url : input).endsWith(
      "/exchange-code",
    ),
  );
}

describe("a code exchange the server could not finish", () => {
  it("shows the sign-in error, never retries the code, and lets a new sign-in start", async () => {
    exchangeFails = true;
    localStorage.setItem(
      `kova-auth:${PK}:pending-states`,
      JSON.stringify([{ state: "st1", createdAt: Date.now() }]),
    );
    await leaveForProvider("st1");
    window.history.replaceState(
      {},
      "",
      "/sign-in?redirect_url=%2Fchat&kova_auth_code=code1&state=st1",
    );
    beginAuthCodeExchangeForTests();

    render(
      <AppAuthProvider>
        <ErrorProbe />
      </AppAuthProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("error")).toHaveTextContent("EXCHANGE_FAILED"),
    );
    await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
    expect(getStoredKovaAuthSessionToken()).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(exchangeCalls()).toHaveLength(1);
    expect(await beginKovaAttempt("outbound", "st2")).toBeInstanceOf(
      AbortSignal,
    );
  });
});

describe("a code exchange that cannot or need not finish", () => {
  it("is refused before the code is spent when the record holds a newer attempt", async () => {
    sentStates("st1", "st2");
    await leaveForProvider("st1");
    await leaveForProvider("st2");

    await returnWithCode("st1");

    await waitFor(() =>
      expect(screen.getByTestId("error")).toHaveTextContent("STATE_MISMATCH"),
    );
    expect(getAuthExchangeStatus()).toBe("failed");
    expect(exchangeCalls()).toHaveLength(0);
  });

  it.each([
    ["a newer sign-in", "succeeded", "tok_other"],
    ["a sign-out", "failed", null],
  ] as const)(
    "settles at once when %s supersedes it, without waiting for the answer",
    async (_, settled, token) => {
      sentStates("st1");
      await leaveForProvider("st1");
      await returnWithCode("st1");
      await waitFor(() => expect(exchangeCalls()).toHaveLength(1));
      expect(isAuthCodeExchangePending()).toBe(true);

      await act(async () => {
        if (token)
          expect(await acceptExplicitSignIn(token, "user-2")).toBe(true);
        else
          await transition(readAuthState()!.rev, {
            state: "signed-out",
            cause: "signed-out",
          });
      });

      expect(getAuthExchangeStatus()).toBe(settled);
      expect(getStoredKovaAuthSessionToken()).toBe(token);
      // The superseded answer changes nothing when it does arrive.
      await act(async () => {
        releaseExchange();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(getAuthExchangeStatus()).toBe(settled);
      expect(getStoredKovaAuthSessionToken()).toBe(token);
      expect(screen.getByTestId("error")).toHaveTextContent("");
    },
  );
});

/** What a probe's sign-in buttons would do, captured to call from a test. */
type EmailActions = {
  magicLink?: () => Promise<void>;
  signUp?: () => Promise<void>;
};
type PasswordActions = { signIn?: () => Promise<void> };

describe("an emailed sign-in while a sign-out is finishing", () => {
  const actions: EmailActions = {};
  function EmailProbe() {
    const signIn = useSignIn();
    const signUp = useSignUp();
    Object.assign(actions, {
      magicLink: async () => {
        await signIn.signIn.magicLink({
          email: "a@test",
          callbackURL: "/chat",
        });
      },
      signUp: async () => {
        await signUp.signUp.email({
          email: "a@test",
          password: "Password-123!",
          name: "A",
        });
      },
    });
    return (
      <output data-testid="email-error">
        {signIn.error ?? ""}|{signUp.error ?? ""}
      </output>
    );
  }

  it("is refused, sends nothing, and says so on the card", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    const signingOut = await transition(readAuthState()!.rev, {
      state: "signing-out",
      token: "tok_live",
    });
    expect(signingOut.ok).toBe(true);
    render(
      <AppAuthProvider>
        <EmailProbe />
      </AppAuthProvider>,
    );
    await waitFor(() => expect(actions.magicLink).toBeDefined());
    fetchMock.mockClear();

    await act(async () => {
      await expect(actions.magicLink!()).rejects.toThrow();
      await expect(actions.signUp!()).rejects.toThrow();
    });

    const [signInError, signUpError] = screen
      .getByTestId("email-error")
      .textContent!.split("|");
    expect(signInError).not.toBe("");
    expect(signUpError).not.toBe("");
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        /magic-link|sign-up/.test(
          String(input instanceof Request ? input.url : input),
        ),
      ),
    ).toHaveLength(0);
    expect(readAuthState()).toMatchObject({
      state: "signing-out",
      token: "tok_live",
    });
    expect(readAuthState()?.attempt).toBeUndefined();
  });
});

describe("a password sign-in while a sign-out is finishing", () => {
  const password: PasswordActions = {};
  function PasswordProbe() {
    const { signIn, error } = useSignIn();
    Object.assign(password, {
      signIn: async () => {
        await signIn.email({ email: "a@test", password: "Password-123!" });
      },
    });
    return <output data-testid="password-error">{error ?? ""}</output>;
  }

  it("is refused, sends nothing, and says so on the card", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    expect(
      (
        await transition(readAuthState()!.rev, {
          state: "signing-out",
          token: "tok_live",
        })
      ).ok,
    ).toBe(true);
    render(
      <AppAuthProvider>
        <PasswordProbe />
      </AppAuthProvider>,
    );
    await waitFor(() => expect(password.signIn).toBeDefined());
    fetchMock.mockClear();

    await act(async () => {
      await expect(password.signIn!()).rejects.toThrow();
    });

    expect(screen.getByTestId("password-error").textContent).not.toBe("");
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        /sign-in\/email/.test(
          String(input instanceof Request ? input.url : input),
        ),
      ),
    ).toHaveLength(0);
    expect(readAuthState()).toMatchObject({
      state: "signing-out",
      token: "tok_live",
    });
  });
});

describe("the SDK dropping its bearer outside its own sign-out", () => {
  const sdk = { clear: () => {} };
  function ClearProbe() {
    Object.assign(sdk, { clear: useKovaAuth().clearSessionToken });
    return null;
  }

  async function dropBearer() {
    render(
      <AppAuthProvider>
        <ClearProbe />
      </AppAuthProvider>,
    );
    await act(async () => sdk.clear());
  }

  it("leaves a signed-in record as it was", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    const before = readAuthState();

    await dropBearer();

    expect(readAuthState()).toEqual(before);
  });

  it("leaves a sign-out the app recorded for the app to finish", async () => {
    expect(await acceptExplicitSignIn("tok_live", "user-1")).toBe(true);
    const signedIn = readAuthState()!;
    expect(
      (
        await transition(signedIn.rev, {
          state: "signing-out",
          token: "tok_live",
        })
      ).ok,
    ).toBe(true);
    const before = readAuthState();

    await dropBearer();

    expect(readAuthState()).toEqual(before);
  });
});
