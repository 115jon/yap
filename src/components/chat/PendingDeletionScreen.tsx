import { useAuth } from "@kova/react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  formatDeletionDate,
  type AccountDeletionStatus,
} from "@/lib/account-deletion-events";
import { apiDelete } from "@/lib/api-client";
import { describeApiError } from "@/lib/api-errors";
import { signOutToSignIn } from "@/lib/sign-out-to-sign-in";

type Pending = Extract<AccountDeletionStatus, { status: "pending" }>;

/** The restore screen PendingDeletionGate shows in place of the app. */
export default function PendingDeletionScreen({
  pending,
}: {
  pending: Pending;
}) {
  const { signOut } = useAuth();
  const [busy, setBusy] = useState<"restore" | "continue" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const date = formatDeletionDate(pending.delete_after);

  const restore = async () => {
    setBusy("restore");
    setError(null);
    try {
      await apiDelete("/api/account/deletion");
      // A fresh start loads the restored profile, servers and sockets.
      window.location.reload();
    } catch (restoreError) {
      setError(describeApiError(restoreError, "restore your account"));
      setBusy(null);
    }
  };

  const keepDeleting = () => {
    setBusy("continue");
    signOutToSignIn(signOut);
  };

  return (
    <main className="flex min-h-dvh w-full items-center justify-center bg-ply-0 px-4 py-10 font-ui text-ink-1 antialiased">
      <section
        aria-labelledby="pending-deletion-title"
        className="w-full max-w-[440px]"
      >
        <h1
          id="pending-deletion-title"
          className="font-display text-[28px] leading-tight font-semibold text-balance"
        >
          Your account is scheduled for deletion on {date}.
        </h1>
        <p className="mt-3 text-ui-base text-pretty text-ink-2">
          {pending.purging
            ? "Deletion has started and can't be stopped now."
            : "Restore it to keep your profile, friends and settings and rejoin your servers. If you do nothing, it is deleted on that date and messages you sent stay, from “Deleted user”."}
        </p>
        {error ? (
          <p className="mt-3 text-ui-sm text-danger-ink" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-6 flex flex-col gap-2 sm:flex-row">
          {pending.purging ? null : (
            <Button
              type="button"
              size="lg"
              loading={busy === "restore"}
              disabled={busy !== null}
              onClick={() => void restore()}
            >
              Restore account
            </Button>
          )}
          <Button
            type="button"
            size="lg"
            variant="secondary"
            loading={busy === "continue"}
            disabled={busy !== null}
            onClick={keepDeleting}
          >
            {pending.purging ? "Sign out" : "Continue deletion"}
          </Button>
        </div>
      </section>
    </main>
  );
}
