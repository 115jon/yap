import { Suspense, useEffect, useState, type ReactNode } from "react";

import {
  ACCOUNT_PENDING_DELETION_EVENT,
  wasPendingDeletionAnnounced,
  type AccountDeletionStatus,
} from "@/lib/account-deletion-events";
import { apiGet } from "@/lib/api-client";
import { hasRecentAuthLogoutIntent } from "@/lib/desktop-auth";
import { lazy } from "@/lib/recoverable-lazy";

// Rare: fetched only once the server says the account is waiting for deletion.
const PendingDeletionScreen = lazy(
  () => import("@/components/chat/PendingDeletionScreen"),
);

type Pending = Extract<AccountDeletionStatus, { status: "pending" }>;

/**
 * The signed-in app, unless the account is waiting for deletion: then a
 * screen that offers to restore it. The server refuses such an account
 * everything else (403 ACCOUNT_PENDING_DELETION); api-client announces the
 * first refusal, and this asks /api/account/deletion for the date.
 */
export function PendingDeletionGate({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);

  useEffect(() => {
    let cancelled = false;
    const check = () => {
      // Asking for deletion signs out; its own 403s are not a sign-in.
      if (hasRecentAuthLogoutIntent()) return;
      void apiGet<AccountDeletionStatus>("/api/account/deletion")
        .then((status) => {
          if (!cancelled && status.status === "pending") setPending(status);
        })
        .catch(() => undefined);
    };
    if (wasPendingDeletionAnnounced()) check();
    window.addEventListener(ACCOUNT_PENDING_DELETION_EVENT, check);
    return () => {
      cancelled = true;
      window.removeEventListener(ACCOUNT_PENDING_DELETION_EVENT, check);
    };
  }, []);

  // The app stays away while the screen loads.
  if (pending)
    return (
      <Suspense
        fallback={<main className="min-h-dvh w-full bg-ply-0" aria-busy />}
      >
        <PendingDeletionScreen pending={pending} />
      </Suspense>
    );
  return <>{children}</>;
}
