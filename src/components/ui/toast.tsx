"use client";

/**
 * Toasts (design-system 14.3, layer 80): transient feedback that isn't tied to
 * a control. Built on sonner for queueing, swipe-to-dismiss, the hotkey and
 * focus handling; the card itself is ours, drawn from Quiet Pro tokens, so it
 * follows every theme without sonner's palette.
 *
 *   toast.success("Server ID copied")
 *   toast.error(describeApiError(err, "ban this member"))
 *
 * Successes and info last 4s. Errors stay until dismissed (14.3). Mount
 * <Toaster /> once at the app root.
 *
 * Placement: bottom-centre below md, bottom-right from md. Either way the
 * stack sits above whatever marks itself `data-floating-avoid` (composer, tab
 * bar, voice dock) or `data-toast-avoid` (a control the toast must not cover
 * and the floating player need not move for) and the home indicator. If it
 * would cover call controls there, it moves above them when space allows.
 */

import * as React from "react";
import { toast as sonner, Toaster as SonnerToaster } from "sonner";

import {
  callControlElements,
  subscribeCallControls,
} from "@/components/chat/floating/call-controls";
import { DitherDots } from "@/components/ui/dither";
import { Icon } from "@/components/ui/icon";
import { HIT } from "@/components/ui/interaction";
import { Led, type LedState } from "@/components/ui/led";
import { useIsMobile } from "@/hooks/useMediaQuery";
import { accountSignal } from "@/lib/auth-state";
import { cn } from "@/lib/utils";

export const TOAST_DURATION_MS = 4000;
/** A join card is read from the corner of the eye and has an action. */
export const JOIN_TOAST_DURATION_MS = 6000;

/**
 * success / info / error are C1 LED toasts on ply-3. `call` is the inverted
 * C2 toast, for a call-state change only (muted, deafened, disconnected,
 * moved); pass its light with `led`. `join` says who walked into a voice
 * channel: the C1 toast with a face stack and a card-wide open target.
 */
export type ToastKind = "success" | "info" | "error" | "call" | "join";

export type ToastOptions = {
  /** Stable id: a repeat replaces the visible toast instead of stacking. */
  id?: string;
  /** Secondary line under the message. */
  description?: React.ReactNode;
  /** Override the kind's default (4s; errors persist). */
  duration?: number;
  /** One short verb ("Undo", "Retry", "Open"), rendered as a silkscreen rule action. */
  action?: { label: string; onClick: () => void };
  /** The toast's light; defaults by kind (talk, off, muted, idle for call). */
  led?: LedState;
  /**
   * It carries the signed-in account's content (a name, a message, a call)
   * or acts on it: it goes when that account does (a sign-out, another
   * account, a page put away in the back/forward cache), on any route.
   * App-level toasts (updates, connection) leave it unset.
   */
  account?: boolean;
  /** `join`: the face stack, drawn between the LED and the text. */
  media?: React.ReactNode;
  /**
   * The toast went away, by itself or dismissed (not when replaced by a repeat).
   * With an id, dismiss runs this synchronously. Do not set React state directly.
   */
  onClose?: () => void;
  /** `join`: the whole card opens this. */
  onOpen?: () => void;
  /** `join`: the open target's accessible name. */
  openLabel?: string;
};

/**
 * The visible toasts that carry the signed-in account's content, each with
 * the account generation it was shown under.
 */
const accountToasts = new Map<string | number, AbortSignal>();
/** The latest account generation watched. */
let watchedAccount: AbortSignal | undefined;

// An account card may still be waiting for Sonner's first render when
// the account changes. Only a card with a live tag may draw its contents.
const goneListeners = new Set<() => void>();
/** Each shown account toast's wrapper, hidden directly as the account goes. */
const accountToastNodes = new Map<string | number, HTMLElement>();

function subscribeGone(listener: () => void) {
  goneListeners.add(listener);
  return () => goneListeners.delete(listener);
}

/** An account toast's card, until it is taken down. */
function AccountToast({
  id,
  children,
}: {
  id: string | number;
  children: React.ReactNode;
}) {
  const gone = React.useSyncExternalStore(
    subscribeGone,
    () => !accountToasts.has(id),
    () => false,
  );
  const wrapper = React.useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      accountToastNodes.set(id, node);
      return () => {
        // A repeat under the same id may have mounted its own already.
        if (accountToastNodes.get(id) === node) accountToastNodes.delete(id);
      };
    },
    [id],
  );
  // A closing card still carries account content until Sonner unmounts it.
  React.useEffect(
    () => () => {
      if (!sonner.getToasts().some((toast) => toast.id === id))
        accountToasts.delete(id);
    },
    [id],
  );
  return (
    <div ref={wrapper} hidden={gone} className="contents">
      {gone ? null : children}
    </div>
  );
}

/**
 * Takes down every toast that carries the account's content, at once: the
 * cards are hidden before this returns, with no exit animation, so nothing
 * of the account is on screen (or in a cached page) after it. `ended`: only
 * the toasts shown under that generation; one shown while its abort is
 * dispatched (a call ending because the account went) belongs to the next.
 * The cards are hidden in the DOM here; React empties them on its next
 * render. `duringRender`: the account can be found gone while React
 * renders (a component reading the record), so React hears of it after.
 */
function dismissAccountToasts(ended?: AbortSignal, duringRender = false) {
  const ids = [...accountToasts].flatMap(([id, shownUnder]) =>
    !ended || shownUnder === ended ? [id] : [],
  );
  if (!ids.length) return;
  for (const id of ids) {
    accountToasts.delete(id);
    const node = accountToastNodes.get(id);
    if (node) node.hidden = true;
  }
  const emptyCards = () => {
    for (const listener of goneListeners) listener();
  };
  if (duringRender) queueMicrotask(emptyCards);
  else emptyCards();
  for (const id of ids) dismiss(id);
}

/**
 * Watched from the first account toast on, whichever route is showing it.
 * Returns the current generation.
 */
function watchAccount(): AbortSignal {
  const signal = accountSignal();
  if (signal === watchedAccount) return signal;
  if (!watchedAccount)
    window.addEventListener("pagehide", (event) => {
      // Before the snapshot is taken: a page restored for someone else
      // shows none of them.
      if (event.persisted) dismissAccountToasts();
    });
  watchedAccount = signal;
  // An abort may come from a read inside a render.
  signal.addEventListener("abort", () => dismissAccountToasts(signal, true), {
    once: true,
  });
  return signal;
}

const KIND: Record<ToastKind, { led: LedState; duration: number }> = {
  success: { led: "talk", duration: TOAST_DURATION_MS },
  info: { led: "off", duration: TOAST_DURATION_MS },
  error: { led: "muted", duration: Number.POSITIVE_INFINITY },
  call: { led: "idle", duration: TOAST_DURATION_MS },
  join: { led: "talk", duration: JOIN_TOAST_DURATION_MS },
};

// A caller's key stays stable. Reuse Sonner's id only while the card is
// active: an exiting card keeps its React state and a pending removal timer.
const active = new Map<
  string,
  {
    id: string | number;
    revision: number;
    close: () => void;
    reopen: () => void;
  }
>();

function dismiss(key?: string | number) {
  // Callers use the public key. The card's buttons have Sonner's numeric id.
  const id = typeof key === "string" ? active.get(key)?.id : key;
  if (key !== undefined && id === undefined) return key;
  sonner.dismiss(id);
  // Retire it before another show(), even in this same frame.
  for (const card of [...active.values()]) {
    if (id === undefined || card.id === id) card.close();
  }
  return key;
}

/* ------------------------------------------------------------------ */
/* Clearance                                                            */
/* ------------------------------------------------------------------ */

const CLEARANCE_VAR = "--rm-toast-clearance";
const GAP_PX = 12;
const STACK_GAP = 8;

// A DM dock can be well above the composer. Start at the ordinary position
// every time, so a dock that's already clear doesn't lift the toast (or
// alternate between lifting and dropping it on successive measurements).
function clearCallControls(clearance: number, vh: number) {
  const bars = callControlElements();
  const list = document.querySelector(".rm-toaster[data-sonner-toaster]");
  if (!list) return clearance;

  // Reserve the expanded stack even when collapsed. The cards themselves
  // keep their layout height while Sonner scales and moves their wrappers.
  const cards = list.querySelectorAll<HTMLElement>(
    '[data-sonner-toast][data-visible="true"]:not([data-removed="true"]) [data-kind]',
  );
  if (!cards.length) return clearance;
  let height = (cards.length - 1) * STACK_GAP;
  const frontHeight = cards[0].offsetHeight;
  for (const card of cards) {
    const size = card.offsetHeight;
    height += size;
    // Leave the entire shadow intact on cards that fit Sonner's wrapper.
    card
      .closest("[data-sonner-toast]")
      ?.toggleAttribute(
        "data-toast-overflow",
        bars.length > 0 && size > frontHeight,
      );
  }
  if (!bars.length) return clearance;

  const { left, right } = list.getBoundingClientRect();
  const style = getComputedStyle(document.documentElement);
  const safe = parseFloat(style.getPropertyValue("--safe-area-bottom")) || 0;
  const top = parseFloat(style.getPropertyValue("--safe-area-top")) || 0;
  const docks = bars
    .map((bar) => bar.getBoundingClientRect())
    .sort((a, b) => b.top - a.top);
  for (const dock of docks) {
    if (!dock.width || !dock.height || dock.right <= left || dock.left >= right)
      continue;
    const bottom = vh - Math.max(clearance, safe) - GAP_PX;
    if (bottom < dock.top || bottom - height > dock.bottom) continue;
    // If there isn't room above, keep Dismiss on screen even at the
    // cost of overlapping the dock.
    clearance = Math.max(
      0,
      Math.min(vh - dock.top, vh - height - GAP_PX - top),
    );
  }
  return clearance;
}

/**
 * Height from the viewport's bottom edge to the top of the highest visible
 * element the stack must not cover: a `data-floating-avoid` one that touches
 * the bottom third of the screen, or a `data-toast-avoid` one at any height.
 * Written to a CSS variable the toaster's offset reads.
 */
export function measureToastClearance(): number {
  if (typeof document === "undefined") return 0;
  const vh = window.innerHeight;
  let clearance = 0;
  document
    .querySelectorAll<HTMLElement>("[data-floating-avoid], [data-toast-avoid]")
    .forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || rect.top >= vh) return;
      // Over a tall composer or an open keyboard such a control sits higher
      // than the bottom third, and the stack would still land on it.
      const high = rect.bottom < vh * (2 / 3);
      if (high && !el.hasAttribute("data-toast-avoid")) return;
      clearance = Math.max(clearance, vh - rect.top);
    });
  clearance = clearCallControls(clearance, vh);
  document.documentElement.style.setProperty(CLEARANCE_VAR, `${clearance}px`);
  return clearance;
}

/* ------------------------------------------------------------------ */
/* Card                                                                 */
/* ------------------------------------------------------------------ */

/**
 * The toast card; exported for specimens. Use `toast.*` to show one.
 *
 * C1 LED toast: an LED, a Bricolage title, a 13px body, an optional
 * silkscreen rule action, a dismiss key. A timed toast carries a still
 * dithered time-left bar along its foot that steps down once a second
 * (never a smooth tween, never a loop; it pauses while the stack is
 * hovered). `call` toasts are inverted.
 */
export function ToastCard({
  id,
  kind,
  message,
  description,
  action,
  led,
  duration,
  media,
  onOpen,
  openLabel,
  revision,
}: {
  id: string | number;
  kind: ToastKind;
  message: React.ReactNode;
  description?: React.ReactNode;
  action?: ToastOptions["action"];
  led?: LedState;
  /** Time left, for the bar. Omitted or infinite: no bar. */
  duration?: number;
  media?: React.ReactNode;
  onOpen?: () => void;
  openLabel?: string;
  /** `join`: bumped by each repeat of the id, which restarts the bar. */
  revision?: number;
}) {
  const spec = KIND[kind];
  const inverted = kind === "call";
  const timed =
    duration !== undefined && Number.isFinite(duration) && duration > 0;
  const bar = timed ? (
    <DitherDots
      key={revision}
      ink={inverted ? "ground" : "accent"}
      coverage={0.6}
      cell={2}
      className="rm-toast-time h-1 w-full"
      style={
        {
          "--toast-duration": `${duration}ms`,
          "--toast-steps": Math.max(1, Math.round(duration / 1000)),
        } as React.CSSProperties
      }
    />
  ) : null;
  if (kind === "join") {
    return (
      <JoinCard
        id={id}
        message={message}
        description={description}
        action={action}
        led={led ?? spec.led}
        media={media}
        onOpen={onOpen}
        openLabel={openLabel}
        bar={bar}
      />
    );
  }
  // No role here: sonner's <section aria-live="polite"> already announces
  // each toast as it is added, and a nested status region inside it makes
  // some screen readers read the toast twice.
  return (
    <div
      data-kind={kind}
      className={cn(
        "group/toast relative w-full overflow-hidden rounded-[2px] border shadow-float forced-colors:border-[CanvasText]",
        inverted
          ? "border-ink-1 bg-ink-1 text-ply-0"
          : "border-line-strong bg-ply-3 text-ink-1",
      )}
    >
      <div className="flex items-start gap-3 py-3 pr-2 pl-4">
        <Led state={led ?? spec.led} size={8} className="mt-1.5" />
        <div className="min-w-0 flex-1 py-px">
          <p
            className={cn(
              "font-display text-pretty text-[15px] leading-5 font-bold wrap-break-word",
              inverted ? "text-ply-0" : "text-ink-1",
            )}
          >
            {message}
          </p>
          {description ? (
            <p
              className={cn(
                "mt-1 text-pretty text-ui-sm",
                inverted ? "text-ply-0/80" : "text-ink-2",
              )}
            >
              {description}
            </p>
          ) : null}
          {action ? (
            <button
              type="button"
              onClick={() => {
                action.onClick();
                dismiss(id);
              }}
              className={cn(
                "silkscreen relative mt-2 inline-flex min-h-8 items-center border-b-2 transition-colors duration-(--dur-1) ease-out pointer-fine:hover:border-accent-ink",
                inverted
                  ? "border-ply-0 text-ply-0"
                  : "border-ink-1 text-ink-1",
                HIT,
              )}
            >
              {action.label}
            </button>
          ) : null}
        </div>
        {/* Revealed on hover or focus with a fine pointer; always shown on touch. */}
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => dismiss(id)}
          className={cn(
            "relative grid size-8 shrink-0 place-items-center rounded-[2px] transition-[color,background-color,opacity] duration-(--dur-1) ease-out pointer-fine:opacity-0 pointer-fine:group-hover/toast:opacity-100 pointer-fine:group-focus-within/toast:opacity-100",
            inverted
              ? "text-ply-0/70 pointer-fine:hover:text-ply-0"
              : "text-ink-3 pointer-fine:hover:bg-tint-2 pointer-fine:hover:text-ink-1",
            HIT,
          )}
        >
          <Icon name="close" size="sm" />
        </button>
      </div>
      {bar}
    </div>
  );
}

/**
 * The `join` card (voice-join-notify): LED, face stack, two lines, and the
 * whole card as one open target. The target is a real button around the two
 * lines whose ::after covers the card; Join and Dismiss are its siblings,
 * above it. One fixed height whatever the copy.
 */
function JoinCard({
  id,
  message,
  description,
  action,
  led,
  media,
  onOpen,
  openLabel,
  bar,
}: {
  id: string | number;
  message: React.ReactNode;
  description?: React.ReactNode;
  action?: ToastOptions["action"];
  led: LedState;
  media?: React.ReactNode;
  onOpen?: () => void;
  openLabel?: string;
  bar: React.ReactNode;
}) {
  const lines = (
    <>
      <span className="block font-display text-[15px] leading-5 font-bold text-ink-1">
        {message}
      </span>
      <span
        className={cn("mt-1 block text-ui-sm text-ink-2", action && "pr-14")}
      >
        {description}
      </span>
    </>
  );
  return (
    <div
      data-kind="join"
      // The face stack's cut is the card's own ply, so it follows the hover.
      className="group/toast relative isolate w-full overflow-hidden rounded-[2px] border border-line-strong bg-ply-3 text-ink-1 shadow-float transition-colors duration-(--dur-1) ease-out [--toast-ply:var(--ply-3)] pointer-fine:hover:bg-ply-4 pointer-fine:hover:[--toast-ply:var(--ply-4)] [[data-preview-hover]_&]:bg-ply-4 [[data-preview-hover]_&]:[--toast-ply:var(--ply-4)] forced-colors:border-[CanvasText]"
    >
      <div className="flex h-[68px] items-center gap-3 py-3 pr-3 pl-4">
        <Led state={led} size={8} />
        {media}
        <div className="min-w-0 flex-1 pr-7">
          {onOpen ? (
            <button
              type="button"
              aria-label={openLabel}
              onClick={() => {
                onOpen();
                dismiss(id);
              }}
              className="block w-full min-w-0 text-left outline-none select-none [-webkit-tap-highlight-color:transparent] after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus active:after:bg-tint-3"
            >
              {lines}
            </button>
          ) : (
            <div>{lines}</div>
          )}
        </div>
      </div>
      {action ? (
        <button
          type="button"
          onClick={() => {
            action.onClick();
            dismiss(id);
          }}
          className={cn(
            "silkscreen absolute right-3 bottom-[15px] z-10 inline-flex min-h-[18px] items-center border-b-2 border-ink-1 text-ink-1 transition-colors duration-(--dur-1) ease-out pointer-fine:hover:border-accent-ink",
            HIT,
          )}
        >
          {action.label}
        </button>
      ) : null}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => dismiss(id)}
        className={cn(
          "absolute top-1 right-1 z-10 grid size-8 place-items-center rounded-[2px] text-ink-3 transition-[color,background-color,opacity] duration-(--dur-1) ease-out pointer-fine:opacity-0 pointer-fine:group-hover/toast:opacity-100 pointer-fine:group-focus-within/toast:opacity-100 pointer-fine:hover:bg-tint-2 pointer-fine:hover:text-ink-1 [[data-preview-hover]_&]:pointer-fine:opacity-100",
          HIT,
        )}
      >
        <Icon name="close" size="sm" />
      </button>
      {bar}
    </div>
  );
}

function show(kind: ToastKind, message: React.ReactNode, opts?: ToastOptions) {
  measureToastClearance();
  const duration = opts?.duration ?? KIND[kind].duration;
  // Reading the account may itself end the previous showing.
  const account = opts?.account ? watchAccount() : undefined;
  const key = opts?.id;
  const current = key !== undefined ? active.get(key) : undefined;
  const revision =
    kind === "join" && key !== undefined ? (current?.revision ?? 0) + 1 : 0;
  let closed = false;
  const forget = () => {
    if (closed) return;
    closed = true;
    if (key !== undefined) {
      const latest = active.get(key);
      if (latest?.id !== id) return;
      active.delete(key);
      // Sonner applies rewrites on its next task. If the old timer fired
      // in between, this id is leaving with the update still queued.
      if (latest.close !== forget) {
        latest.reopen();
        return;
      }
    }
    if (!accountToastNodes.has(id)) accountToasts.delete(id);
    opts?.onClose?.();
  };
  const id = sonner.custom(
    (id) => {
      const card = (
        <ToastCard
          id={id}
          kind={kind}
          message={message}
          description={opts?.description}
          action={opts?.action}
          led={opts?.led}
          duration={duration}
          media={opts?.media}
          onOpen={opts?.onOpen}
          openLabel={opts?.openLabel}
          revision={revision}
        />
      );
      return opts?.account ? <AccountToast id={id}>{card}</AccountToast> : card;
    },
    {
      id: current?.id,
      // Sonner restarts a repeat's timer only from what is left of its
      // duration, and keeps that unless the duration changes. A join refills
      // the time, so the value alternates by a millisecond per revision.
      duration: duration + (revision % 2),
      onDismiss: forget,
      onAutoClose: forget,
    },
  );
  if (key !== undefined)
    active.set(key, {
      id,
      revision,
      close: forget,
      reopen: () => {
        // A deferred rewrite still belongs to the original account.
        if (account && accountSignal() !== account) {
          opts?.onClose?.();
          return;
        }
        show(kind, message, opts);
      },
    });
  // A repeat under the same id takes the new toast's tag.
  if (account) accountToasts.set(id, account);
  else accountToasts.delete(id);
  return key ?? id;
}

export const toast = {
  success: (message: React.ReactNode, opts?: ToastOptions) =>
    show("success", message, opts),
  info: (message: React.ReactNode, opts?: ToastOptions) =>
    show("info", message, opts),
  error: (message: React.ReactNode, opts?: ToastOptions) =>
    show("error", message, opts),
  /** Inverted: a call-state change (muted, deafened, disconnected, moved). */
  call: (message: React.ReactNode, opts?: ToastOptions) =>
    show("call", message, opts),
  /** Someone joined a voice channel; a repeat of `id` rewrites it in place. */
  join: (message: React.ReactNode, opts?: ToastOptions) =>
    show("join", message, opts),
  dismiss,
};

/**
 * Copies text and confirms with a toast. Failure (no permission, insecure
 * context) is an error toast instead of silence.
 */
export async function copyToClipboard(
  text: string,
  label = "Copied",
): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(label, { id: "rm-copied" });
    return true;
  } catch {
    toast.error("Couldn't copy. Your browser blocked clipboard access.", {
      id: "rm-copied",
    });
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Toaster                                                              */
/* ------------------------------------------------------------------ */

/** The larger of the clearance and safe area, plus the viewport gap. */
const BOTTOM = `calc(max(var(${CLEARANCE_VAR}, 0px), var(--safe-area-bottom, 0px)) + ${GAP_PX}px)`;

export function Toaster() {
  const isMobile = useIsMobile();

  const region = React.useRef<HTMLElement>(null);

  // show() runs before Sonner inserts a card. Watch the stack, never the
  // offset we write or the transforms Sonner animates.
  React.useEffect(() => {
    const measure = () => measureToastClearance();
    const root = region.current;
    if (!root) return;
    const sizes =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    const refresh = () => {
      sizes?.disconnect();
      if (!root.isConnected) return;
      const bars = callControlElements();
      const cards = root.querySelectorAll<HTMLElement>(
        "[data-sonner-toast] [data-kind]",
      );
      if (!cards.length) return;
      if (sizes && bars.length) {
        cards.forEach((card) => sizes.observe(card));
        // An audio DM becoming a video call moves the same dock without
        // resizing it. Observe the containers that determine its position.
        for (const bar of bars) {
          for (
            let el: HTMLElement | null = bar;
            el && el !== document.body;
            el = el.parentElement
          ) {
            sizes.observe(el);
          }
        }
      }
      measure();
    };
    const observer = new MutationObserver(refresh);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ["data-visible", "data-removed"],
    });
    const unsubscribe = subscribeCallControls(() => queueMicrotask(refresh));
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      sizes?.disconnect();
      unsubscribe();
      window.removeEventListener("resize", measure);
    };
  }, []);

  return (
    <SonnerToaster
      ref={region}
      position={isMobile ? "bottom-center" : "bottom-right"}
      visibleToasts={3}
      gap={STACK_GAP}
      offset={{ bottom: BOTTOM, right: 16, left: 16 }}
      // sonner's own phone layout (< 600px) reads these.
      mobileOffset={{ bottom: BOTTOM, right: 12, left: 12 }}
      containerAriaLabel="Notifications"
      // Unstyled: the card is ToastCard. Above sonner's 600px phone layout
      // every toast takes the stack width, so stacked cards line up.
      toastOptions={{ unstyled: true, className: "min-[601px]:w-(--width)" }}
      // Layer 80 (11.1) instead of sonner's 999999999.
      // Card width 360; sonner's own 400ms height tween is replaced by a
      // 200ms transform/opacity transition in styles/foundation.css.
      style={{ zIndex: 80, "--width": "360px" } as React.CSSProperties}
      className="rm-toaster"
    />
  );
}
