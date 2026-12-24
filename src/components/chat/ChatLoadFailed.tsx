import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useFocusLostRef } from "./useFocusLostRef";

interface ChatLoadFailedProps {
  state: "failed" | "retrying" | null | undefined;
  onRetry: () => void;
  /** The row went while it held the focus, which fell to the page. */
  onFocusLost?: () => void;
  className?: string;
}

/**
 * Shown at an edge of the message list that could not be loaded. It overlays
 * the list, so the reader is not moved when it comes or goes.
 */
export function ChatLoadFailed({
  state,
  onRetry,
  onFocusLost,
  className,
}: ChatLoadFailedProps) {
  const watchFocus = useFocusLostRef(onFocusLost);

  // The live region stays mounted: one added along with its words is not
  // reliably read out.
  return (
    <div role="status" className={cn(className)}>
      {state && (
        <div
          ref={watchFocus}
          className="flex h-10 items-center justify-center gap-3 border-y border-line bg-ply-0 px-4"
        >
          <span className="min-w-0 truncate text-ui-sm text-ink-2">
            Couldn't load messages.
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={state === "retrying"}
            onClick={onRetry}
          >
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}
