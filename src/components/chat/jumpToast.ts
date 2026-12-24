import { toast } from "@/components/ui/toast";

// Module state, not a hook's: the toast outlives a remount of the chat.
let shown: string | number | undefined;

/** Takes the last failed jump's toast away. */
export function clearJumpToast() {
  // Without an id, `dismiss` closes every toast.
  if (shown === undefined) return;
  toast.dismiss(shown);
  shown = undefined;
}

export function sayJumpFailed(text: string) {
  clearJumpToast();
  // A new id each time. A repeat under an id just dismissed is merged into the
  // toast that is still leaving, and removed with it.
  shown = toast.error(text);
}
