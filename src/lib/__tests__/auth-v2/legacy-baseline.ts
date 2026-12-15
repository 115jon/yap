import { installTwoTabs } from "./two-tabs";

export const publishableKey = "pk_test_auth";
export const tokenKey = `kova-auth:${publishableKey}:session-token`;
export const revisionKey = "yap:auth-revision";
export const firstToken = "credential-first";
export const secondToken = "credential-second";

type Revision = { rev: number; kind: "signin" | "signout" };
type RevisionApi = { capture(): number; readRev(): Revision };
type AccountApi = {
  noteVerifiedAccountSession(token: string, userId: string): void;
};
type DesktopApi = typeof import("../../desktop-auth") & {
  acceptDesktopSignIn?(
    token: string,
    startedAt: number,
    revision?: number,
  ): boolean;
  suspendDesktopSessionForSignOut?(): { finish(): boolean };
};

// The reference stack has these modules, but main does not. Keep the imports
// optional so this suite can also exercise entry points that exist on main.
const revisionModules = import.meta.glob<RevisionApi>("../../auth-revision.ts");
const accountModules = import.meta.glob<AccountApi>("../../account-session.ts");
export const hasLegacyRevision = Boolean(
  revisionModules["../../auth-revision.ts"],
);

export async function loadAuthTab<T = undefined>(
  harness: ReturnType<typeof installTwoTabs>,
  tab: "first" | "second",
  loadFeatures?: () => Promise<T>,
) {
  return harness.load(tab, async () => {
    const desktop: DesktopApi = await import("../../desktop-auth");
    const recovery = await import("../../app-session-recovery");
    const revision = await revisionModules["../../auth-revision.ts"]?.();
    const account = await accountModules["../../account-session.ts"]?.();
    const features = await loadFeatures?.();
    return {
      desktop,
      recovery,
      revision,
      features,
      verify(token: string, userId: string) {
        account?.noteVerifiedAccountSession(token, userId);
      },
      signIn(token: string, userId: string, startedAt = Date.now()) {
        if (desktop.acceptDesktopSignIn) {
          if (!desktop.acceptDesktopSignIn(token, startedAt)) return false;
        } else {
          desktop.setDesktopAuthSession(token);
        }
        account?.noteVerifiedAccountSession(token, userId);
        return desktop.getStoredKovaAuthSessionToken() === token;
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
