"use client";

import { useState } from "react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/** `serverId` is the server the menu was opened in. */
export type KickTarget = {
  serverId: string;
  userId: string;
  username: string;
};

/** Confirms a kick. A failure stays in the dialog so it can be retried. */
export function KickMemberDialog({
  target,
  onClose,
  onKick,
}: {
  target: KickTarget | null;
  onClose: () => void;
  onKick: (target: KickTarget) => Promise<void>;
}) {
  // Keep the name through the exit animation, after `target` clears.
  const [name, setName] = useState(target?.username ?? "");
  if (target && target.username !== name) setName(target.username);

  return (
    <ConfirmDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Kick member"
      description={`${name} will be removed from this server. They can rejoin with an invite.`}
      confirmLabel="Kick"
      irreversible
      errorAction="kick this member"
      onConfirm={() => (target ? onKick(target) : undefined)}
    />
  );
}
