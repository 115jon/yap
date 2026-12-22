/**
 * Says that a menu or sheet list goes on: a fade with an arrow over each edge
 * that has rows past it, gone at that end. Scrollbars are often invisible until
 * a scroll, and the edge can fall between two rows, where a fade alone shows
 * nothing.
 */

import * as React from "react";

import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export function useScrollMore() {
  const [element, setElement] = React.useState<HTMLElement | null>(null);
  const [above, setAbove] = React.useState(false);
  const [below, setBelow] = React.useState(false);

  const measure = React.useCallback(() => {
    if (!element) return;
    const past = element.scrollHeight - element.clientHeight;
    setAbove(element.scrollTop > 1);
    setBelow(past - element.scrollTop > 1);
  }, [element]);

  // Rows can change under an open list; a list already at its maximum height
  // does not resize when they do.
  React.useLayoutEffect(measure);

  React.useEffect(() => {
    if (!element) return;
    element.addEventListener("scroll", measure, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [element, measure]);

  return { setElement, element, above, below };
}

/**
 * A direct child of the scroller: first for `above`, last for `below`. It takes
 * no room of its own, and `from-ply-3` matches the menu and sheet surface.
 */
export function ScrollMoreFade({
  edge,
  className,
}: {
  edge: "above" | "below";
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      data-scroll-more={edge}
      className={cn(
        "pointer-events-none sticky z-10 flex h-6 shrink-0 justify-center from-ply-3 from-40% to-transparent text-ink-2",
        edge === "above"
          ? "top-0 -mb-6 items-start bg-linear-to-b"
          : "bottom-0 -mt-6 items-end bg-linear-to-t",
        className,
      )}
    >
      <Icon name={edge === "above" ? "chevronUp" : "chevronDown"} size="xs" />
    </div>
  );
}
