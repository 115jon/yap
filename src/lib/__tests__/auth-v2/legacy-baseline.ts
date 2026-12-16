import { deferred, type installTwoTabs, type TabId } from "./two-tabs";

export const publishableKey = "pk_test_auth";
export const firstToken = "credential-first";
export const secondToken = "credential-second";

export type AuthRecord = {
  rev: number;
  nonce: string;
  state: "signed-in" | "signing-out" | "signed-out";
  token?: string;
  userId?: string;
};

export const authKey = "yap:auth";
const legacyTokenKey = `kova-auth:${publishableKey}:session-token`;
const legacyRevisionKey = "yap:auth-revision";
const hasRevision = !!Object.keys(import.meta.glob("../../auth-revision.ts"))
  .length;
const hasAuthRecord = !!Object.keys(import.meta.glob("../../auth-state.ts"))
  .length;

export function readAuthRecord(): AuthRecord | null {
  const value = localStorage.getItem(authKey);
  return value ? (JSON.parse(value) as AuthRecord) : null;
}

export function authWriteKey(kind: "record" | "credential" = "record") {
  if (hasAuthRecord) return authKey;
  return kind === "record" && hasRevision ? legacyRevisionKey : legacyTokenKey;
}

type AccountApi = {
  noteVerifiedAccountSession(token: string, userId: string): void;
};
type DesktopApi = typeof import("../../desktop-auth") & {
  acceptDesktopSignIn?(
    token: string,
    startedAt: number,
  ): boolean | Promise<boolean>;
  acceptExplicitSignIn?(token: string, userId: string): Promise<boolean>;
};
type SignOutApi = typeof import("../../sign-out-to-sign-in") & {
  finishDesktopSignOut?(
    signOut: () => Promise<void>,
    target: string,
  ): Promise<boolean>;
};

const accountModules = import.meta.glob<AccountApi>("../../account-session.ts");

export async function loadAuthTab<T = undefined>(
  harness: ReturnType<typeof installTwoTabs>,
  tab: TabId,
  loadFeatures?: () => Promise<T>,
) {
  return harness.load(tab, async () => {
    const desktop: DesktopApi = await import("../../desktop-auth");
    const recovery = await import("../../app-session-recovery");
    const signOut: SignOutApi = await import("../../sign-out-to-sign-in");
    const account = await accountModules["../../account-session.ts"]?.();
    const features = await loadFeatures?.();
    return {
      desktop,
      recovery,
      features,
      verify(token: string, userId: string) {
        account?.noteVerifiedAccountSession(token, userId);
      },
      async signIn(token: string, userId: string, startedAt = Date.now() + 1) {
        if (desktop.acceptExplicitSignIn) {
          return desktop.acceptExplicitSignIn(token, userId);
        }
        if (desktop.acceptDesktopSignIn) {
          if (!(await desktop.acceptDesktopSignIn(token, startedAt)))
            return false;
        } else {
          desktop.setDesktopAuthSession(token);
        }
        account?.noteVerifiedAccountSession(token, userId);
        return desktop.getStoredKovaAuthSessionToken() === token;
      },
      signOut(after = async () => {}) {
        if (signOut.finishDesktopSignOut) {
          return signOut.finishDesktopSignOut(after, "/sign-in");
        }
        const finished = deferred<boolean>();
        signOut.signOutToSignIn(async () => {
          try {
            await after();
          } finally {
            finished.resolve(!desktop.getStoredKovaAuthSessionToken());
          }
        });
        return finished.promise;
      },
    };
  });
}
type TransportRequest = {
  path: string;
  method: string;
  bearer: string | null;
  body: unknown;
};

/** Replace only the transport. The gateway, API client and stores stay real. */
export function inspectFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): TransportRequest {
  const request = input instanceof Request ? input : null;
  const url = new URL(request?.url ?? String(input), window.location.origin);
  const authorization = new Headers(init?.headers ?? request?.headers).get(
    "Authorization",
  );
  return {
    path: url.pathname.replace(/^\/api\/pub\/apps\/[^/]+\//, "/auth/"),
    method: init?.method ?? request?.method ?? "GET",
    bearer: authorization?.replace(/^Bearer /, "") ?? null,
    body:
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as unknown)
        : undefined,
  };
}
