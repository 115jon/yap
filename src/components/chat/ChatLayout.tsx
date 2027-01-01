import {
  recheckAppSession,
  getAppSessionState,
  leavesForSignIn,
  useAppSessionState,
  useAppSuspended,
} from "@/lib/app-session-recovery";
import {
  epochOf,
  readAuthState,
  subscribeAuthState,
  type AuthState,
} from "@/lib/auth-state";
import { leaveForSignIn } from "@/hooks/useBackButton";
import CommandMenu from "@/components/CommandMenu";
import { Button } from "@/components/ui/button";
import { ChatGateway } from "@/components/chat/ChatGateway";
import ChatPageClient from "@/components/chat/ChatPageClient";
import { ConnectionReturn } from "@/components/chat/ConnectionReturn";
import { ConnectionOverlay } from "@/components/chat/ConnectionOverlay";
import { ImageViewerModal } from "@/components/chat/ImageViewerModal";
import { PendingDeletionGate } from "@/components/chat/PendingDeletionGate";
import { SettingsHost } from "@/components/chat/SettingsHost";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { ensureMediaGrant } from "@/lib/media-grant";
import { useAuthExchangeStatus } from "@/lib/auth-exchange-status";
import { useChatStore } from "@/stores/chat-store";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { flushSync } from "react-dom";
import { loadChunk } from "@/lib/load-chunk";
import { lazy } from "@/lib/recoverable-lazy";
import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

// The rare blocked screen stays off the boot path; it is fetched once the
// chat has mounted, so it is ready offline too.
const loadBlockedPanel = () =>
  loadChunk(() => import("@/components/chat/SessionBlockedPanel"));
const SessionBlockedPanel = lazy(() =>
  loadBlockedPanel().catch(() => {
    // As lib/recoverable-lazy does: the recovery script takes the failure,
    // and this screen still offers its own reload.
    window.__yapRecover?.();
    return { default: BlockedPanelUnavailable };
  }),
);

/** Offline or after a deploy, the panel may not load: offer a reload. */
function BlockedPanelUnavailable() {
  return (
    <div role="alert">
      <p>Yap couldn't load this screen.</p>
      <Button
        variant="secondary"
        autoFocus
        onClick={() => window.location.reload()}
      >
        Reload
      </Button>
    </div>
  );
}

/**
 * The signed-in shell behind /chat: one of four modules the server build leaves
 * out (vite.config.ts, importProtection: ChatLayout, ChatPageClient,
 * RoomVoiceView, ProfilePanel), because the route renders only in
 * the browser (`ssr: "data-only"`). Nothing the server renders may import it.
 */

function buildPostAuthCallbackUrl(): string {
  if (typeof window === "undefined") return "/chat";

  const url = new URL(window.location.href);
  url.searchParams.delete("kova_auth_code");
  url.searchParams.delete("ralph_auth_code");
  url.searchParams.delete("code");

  return `${url.pathname}${url.search}${url.hash}`;
}

export function ChatLayout({ userId }: { userId: string }) {
  if (userId === "oauth-callback") {
    return <ChatAuthCallbackGate />;
  }

  return <ChatSessionView userId={userId} />;
}

/** The account this view has shown, as far as the auth record has named it. */
type ShownAccount = {
  epoch?: number;
  userId?: string;
  changed?: boolean;
  /** Changed, from an account this view never learned the name of. */
  unnamed?: boolean;
};
type AccountVerdict = "same" | "changed" | "unknown";

/**
 * Whether the record still holds the account this view showed, and what the
 * view now knows of it. A route that named its user starts from that id; a
 * "web" route (the document request carried no credentials, so the browser's
 * record decides) learns it once the first signed-in record it showed is
 * verified. A new account generation with no user id yet is "unknown" until
 * it is identified, on every route. Once found to be another account, the
 * view stays "changed" until a reload.
 */
function shownAccountVerdict(
  shown: ShownAccount,
  record: AuthState | null,
): [ShownAccount, AccountVerdict] {
  if (shown.changed) return [shown, "changed"];
  if (record?.state !== "signed-in") return [shown, "same"];
  const epoch = epochOf(record);
  if (record.userId) {
    if (shown.userId && shown.userId !== record.userId)
      return [{ ...shown, changed: true }, "changed"];
    // A view that never learned its account's name can't tell a new
    // generation's account from its own.
    if (!shown.userId && shown.epoch !== undefined && shown.epoch !== epoch)
      return [{ ...shown, changed: true, unnamed: true }, "changed"];
    return [
      shown.epoch === epoch && shown.userId === record.userId
        ? shown
        : { ...shown, epoch, userId: record.userId },
      "same",
    ];
  }
  // The generation this view showed (or the first it sees): the account it
  // showed, even before the record names it.
  if (shown.epoch === undefined) return [{ ...shown, epoch }, "same"];
  return [shown, shown.epoch === epoch ? "same" : "unknown"];
}

function ChatSessionView({ userId }: { userId: string }) {
  const cachedChat = useRef<HTMLDivElement | null>(null);
  /** Whether someone was typing in the chat when it last went. */
  const focusWasInChat = useRef(false);
  // Detached before the chat leaves the document, while focus is still there.
  const chatRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) {
      const active = document.activeElement;
      // Only a text field: focus on a button, a list or a checkbox comes
      // back to nothing rather than opening a phone keyboard.
      focusWasInChat.current =
        !!active &&
        !!cachedChat.current?.contains(active) &&
        active.matches(
          "textarea, [contenteditable='true'], input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=button], [type=submit], [type=reset], [type=color], [type=image], [type=hidden])",
        );
    }
    cachedChat.current = node;
  }, []);
  // Kept for this mount only: a back/forward cache restore keeps it too.
  const [shownAccount, setShownAccount] = useState<ShownAccount>(() =>
    userId === "web" ? {} : { userId },
  );
  const [restoring, setRestoring] = useState(false);
  // Parked in the back/forward cache: the snapshot keeps nothing of the chat.
  const [parked, setParked] = useState(false);
  const session = useAppSessionState();
  const record = useSyncExternalStore(
    subscribeAuthState,
    readAuthState,
    () => null,
  );
  const [shown, verdict] = shownAccountVerdict(shownAccount, record);
  if (shown !== shownAccount) setShownAccount(shown);
  const accountChanged = verdict === "changed";
  const suspended = useAppSuspended();
  const reloadable =
    session === "storage-unavailable" || accountChanged || suspended;
  // While the account behind the record is checked (a new generation not
  // named yet, which every write but an older build's bearer names, or a
  // session restored after the page came back), the chat goes entirely: no
  // view, no dialog in the body, no call, no socket. The same account gets a
  // fresh chat back; another one gets only Reload.
  const checking =
    !reloadable && (restoring || parked || verdict === "unknown");
  // A sign-out in this browser (this tab or another), or another device
  // signing this one out: the chat goes now, and the tab follows to the
  // sign-in page once the record lands signed-out (docs/auth.md I10). An
  // expired or ended session keeps what is on screen behind the strip.
  const leaving = leavesForSignIn(record);
  const left = leaving && record?.state === "signed-out";
  const blocked = reloadable || checking || leaving;
  const check = useCallback(async () => {
    if (await recheckAppSession()) setRestoring(false);
  }, []);
  // A new generation is identified by asking the server who it is: a real
  // grant request (the grant names the user), never a cached answer.
  const unknown = !reloadable && verdict === "unknown";
  const unknownEpoch = unknown && record ? epochOf(record) : null;
  const [failedEpoch, setFailedEpoch] = useState<number | null>(null);
  const identifyFailed = unknownEpoch !== null && failedEpoch === unknownEpoch;
  /** Whether the server named the account of generation `epoch`. */
  const identify = useCallback(async (epoch: number) => {
    // The grant names its user on the record as it lands.
    await ensureMediaGrant({ force: true, fresh: true });
    // Named now (as this account or another): the verdict follows the record.
    const named = readAuthState();
    return !named || epochOf(named) !== epoch || !!named.userId;
  }, []);
  useEffect(() => {
    if (unknownEpoch === null) return;
    void identify(unknownEpoch).then((named) => {
      if (!named) setFailedEpoch(unknownEpoch);
    });
  }, [unknownEpoch, identify]);
  const retry = useCallback(async () => {
    if (unknownEpoch === null) return check();
    setFailedEpoch(null);
    if (!(await identify(unknownEpoch))) setFailedEpoch(unknownEpoch);
  }, [check, identify, unknownEpoch]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onHide = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      // Before the snapshot is taken: the chat and the dialogs it put in the
      // body go now, so a page restored for someone else shows none of them.
      flushSync(() => setParked(true));
    };
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setParked(false);
      const record = readAuthState();
      if (
        record?.state === "signed-in" &&
        (!record.expiresAt || record.expiresAt > Date.now()) &&
        getAppSessionState() === "active"
      )
        return;
      setRestoring(true);
      void check();
      clearTimeout(timer);
      timer = setTimeout(() => void check(), 15_000);
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
    };
  }, [check]);
  const panel = useRef<HTMLElement>(null);
  const wasBlocked = useRef(false);
  useEffect(() => {
    if (blocked) {
      // Focus goes with the chat to the screen that replaced it (a Reload
      // there takes it when it mounts).
      if (panel.current && !panel.current.contains(document.activeElement))
        panel.current.focus({ preventScroll: true });
    } else if (
      wasBlocked.current &&
      focusWasInChat.current &&
      (document.activeElement === document.body ||
        document.activeElement === null)
    ) {
      // Back from a check, focus returns where it was: in the chat, at its
      // message box if it has one. Focus that was elsewhere stays there (a
      // phone keyboard opens only for someone who was typing).
      cachedChat.current
        ?.querySelector<HTMLElement>("textarea, [contenteditable='true']")
        ?.focus({ preventScroll: true });
    }
    wasBlocked.current = blocked;
  }, [blocked]);
  useEffect(() => {
    void loadBlockedPanel().catch(() => {});
  }, []);
  useEffect(() => {
    // A full load: nothing of this account stays in memory either.
    if (left) leaveForSignIn();
  }, [left]);
  useEffect(() => {
    // Another account: the socket goes now, not after the grace an unmount
    // leaves for a remount. A new account generation already ends it
    // (chat-gateway.ts), but some changes keep the generation: this route
    // opened for someone other than the signed-in account, or a record not
    // named yet is named as someone else.
    if (accountChanged) useChatStore.getState().gateway.disconnectGateway();
  }, [accountChanged]);

  return (
    <>
      {blocked ? (
        <section
          ref={panel}
          tabIndex={-1}
          className="grid min-h-dvh place-content-center bg-[var(--rm-bg-primary)] outline-none"
          aria-label="Session recovery"
        >
          {leaving ? (
            <p role="status">Signing out…</p>
          ) : (
            <Suspense fallback={<p role="status">Checking your session…</p>}>
              <SessionBlockedPanel
                session={session}
                accountChanged={accountChanged}
                accountUnnamed={!!shown.unnamed}
                suspended={suspended}
                reloadable={reloadable}
                checkFailed={identifyFailed}
                check={retry}
              />
            </Suspense>
          )}
        </section>
      ) : null}
      {blocked ? null : (
        <div ref={chatRef} className="h-full">
          {/* An account waiting for deletion gets the restore screen instead. */}
          <PendingDeletionGate>
            <ChatGateway authenticatedUserId={userId} />
            {/* The app is inert while the cold-load screen covers it. */}
            <ConnectionOverlay>
              <ChatPageClient />
              <ImageViewerModal />
              <SettingsHost />
              <ConnectionReturn />
              <CommandMenu />
            </ConnectionOverlay>
          </PendingDeletionGate>
        </div>
      )}
    </>
  );
}

function ChatAuthCallbackGate() {
  const exchange = useAuthExchangeStatus();
  const navigate = useNavigate();
  const target = buildPostAuthCallbackUrl();
  const authenticated =
    exchange === "succeeded" && !!getStoredKovaAuthSessionToken();

  useEffect(() => {
    if (authenticated) void navigate({ href: target, replace: true });
  }, [authenticated, navigate, target]);

  if (exchange === "failed") {
    return (
      <Navigate
        to="/sign-in"
        search={{ redirect_url: target, auth_failed: true }}
        replace
      />
    );
  }
  // No code reached this document: the sign-in route decides from the record.
  if (exchange === "idle") {
    return <Navigate to="/sign-in" search={{ redirect_url: target }} replace />;
  }

  return <div className="min-h-dvh bg-[var(--rm-bg-primary)]" />;
}
