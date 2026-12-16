import { loadChunk } from "@/lib/load-chunk";
/** A sign-out that could not start or finish: say so instead of looking stuck. */
export function sayNotSignedOut(): void {
  void loadChunk(() => import("@/components/ui/toast"))
    .then(({ toast }) =>
      toast.error("Couldn't sign out. Try again.", { id: "rm-sign-out" }),
    )
    .catch(() => {});
}
