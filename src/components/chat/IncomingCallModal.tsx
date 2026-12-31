"use client";

import { CALL_ACCEPT } from "@/components/ui/dock";
import { TileAvatar } from "@/components/voice/TileParts";
import { TILE_SURFACE, useTileTintStyle } from "@/components/voice/tile-utils";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useUserResolution } from "@/hooks/useUserResolution";
import { playRingStop, resumeSoundContext } from "@/lib/sounds";
import {
  disposePrewarmedAudioContext,
  prewarmAudioContext,
} from "@/lib/voice/prewarm-audio-context";
import { useChatStore } from "@/stores/chat-store";
import { useCallStore } from "@/stores/useCallStore";
import { Icon } from "@/components/ui/icon";
import { LedLabel } from "@/components/ui/led";
import { FocusScope } from "@radix-ui/react-focus-scope";
import { Portal } from "radix-ui";
import { Presence } from "radix-ui/internal";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import InlineEmojiText from "./InlineEmojiText";

/** Long enough for the empty live region to be in the accessibility tree. */
const ANNOUNCE_DELAY_MS = 100;

/**
 * The incoming call card (talk-tree-spec §8 Voice): a 320px float at the
 * top-right, no scrim, so whatever you were doing stays readable. The caller
 * is drawn as a call tile (their colour, square avatar and the ringing ring,
 * the one loop allowed in a call, unmounted when ringing ends), named in
 * Bricolage with a Ringing LED word. Keys are 48: Decline is the solid
 * danger fill, Accept the talk-green key.
 *
 * A call may come while someone is typing, so no key or click meant for the
 * page answers it. The card takes the focus only when nothing has it, and then
 * itself, not a button; F8 brings the focus over; Escape declines inside only.
 * It is no Dialog: that layer closes on a click elsewhere and on any Escape.
 */
export function IncomingCallModal() {
  const {
    status,
    callId,
    remoteUser,
    channelId: callChannelId,
  } = useCallStore();
  const gateway = useChatStore((s) => s.gateway);
  const activeChannelId = useChatStore((s) => s.activeChannelId);
  const dispatch = useChatStore((s) => s.dispatch);
  const [renderedCall, setRenderedCall] = useState<{
    callId: string;
    channelId: string | null;
    remoteUser: NonNullable<typeof remoteUser>;
  } | null>(null);

  const activeCaller = useUserResolution(
    renderedCall?.remoteUser.id ?? remoteUser?.id,
    renderedCall?.remoteUser ?? remoteUser,
  );
  const tintStyle = useTileTintStyle(
    renderedCall?.remoteUser.id ?? remoteUser?.id,
  );
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  /** Set by F8, so that Escape on a card that only took a free focus is left
   *  to the page. */
  const reachedRef = useRef(false);
  /** Pauses the focus trap of an open dialog while the card has the focus. */
  const [pausesTraps, setPausesTraps] = useState(false);
  const announcedIdRef = useRef<string | null>(null);
  const [announces, setAnnounces] = useState(false);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (status === "ringing_incoming" && remoteUser && callId) {
      // Retain caller data while the controlled Dialog exits.
      // eslint-disable-next-line react-hooks-js/set-state-in-effect
      setRenderedCall({ callId, channelId: callChannelId, remoteUser });
    }
  }, [callChannelId, callId, remoteUser, status]);

  const shouldRender =
    status === "ringing_incoming" && !!remoteUser && !!callId;
  const activeCall =
    renderedCall ??
    (remoteUser && callId
      ? { callId, channelId: callChannelId, remoteUser }
      : null);
  const dialogOpen =
    shouldRender &&
    activeCall !== null &&
    activeChannelId !== activeCall.channelId;

  const ringingId = activeCall?.callId;
  const handleDecline = useCallback(() => {
    if (!ringingId) return;
    disposePrewarmedAudioContext();
    playRingStop();
    resumeSoundContext();
    gateway?.sendCallDecline(ringingId);
    useCallStore.getState().endCall("declined");
  }, [gateway, ringingId]);

  useEffect(() => {
    if (!dialogOpen || !card) return;
    // Before the dialogs' own Escape, which listens on the document.
    const onKeyDown = (event: KeyboardEvent) => {
      const focused = document.activeElement;
      if (event.key === "F8") {
        if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
          return;
        event.preventDefault();
        reachedRef.current = true;
        if (card.contains(focused)) return;
        card.focus();
        // A dialog under the card took it back.
        if (!card.contains(document.activeElement)) setPausesTraps(true);
      } else if (
        event.key === "Escape" &&
        card.contains(focused) &&
        (focused !== card || reachedRef.current)
      ) {
        event.preventDefault();
        event.stopPropagation();
        handleDecline();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [card, dialogOpen, handleDecline]);

  // The card takes the focus only when nothing has it, and gives it back only
  // when it still has it (it stays for its exit). Not in a cleanup: React puts
  // the focus back that moves during those.
  useLayoutEffect(() => {
    if (!card) return;
    const focused = document.activeElement;
    if (dialogOpen) {
      if (!focused || focused === document.body) card.focus();
      return;
    }
    if (card.contains(focused)) returnFocusRef.current?.focus();
    returnFocusRef.current = null;
    reachedRef.current = false;
    // The next call must not start with it.
    // eslint-disable-next-line react-hooks-js/set-state-in-effect
    setPausesTraps(false);
  }, [card, dialogOpen]);

  // Once per call. The region has to be there, empty, before its text is.
  useEffect(() => {
    if (!dialogOpen || !card || announcedIdRef.current === ringingId) return;
    const timer = setTimeout(() => {
      announcedIdRef.current = ringingId ?? null;
      setAnnounces(!card.contains(document.activeElement));
    }, ANNOUNCE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setAnnounces(false);
    };
  }, [card, dialogOpen, ringingId]);

  if (!activeCall) return null;

  const handleAccept = () => {
    // Prewarm AudioContext during this user gesture.
    prewarmAudioContext();
    resumeSoundContext();
    window.dispatchEvent(new CustomEvent("force-voice-disconnect"));
    gateway?.sendCallAccept(activeCall.callId);

    // Navigate to the DM channel
    if (callChannelId) {
      if (useChatStore.getState().activeServerId !== "@me") {
        dispatch({
          type: "SWITCH_SERVER",
          serverId: "@me",
          channelId: callChannelId,
        });
      } else {
        dispatch({ type: "SET_ACTIVE_CHANNEL", channelId: callChannelId });
      }
    }
  };

  return (
    // New for each call: a dialog that is open hides what was there before it
    // from screen readers. aria-live keeps a dialog opened later from doing so.
    <Portal.Root
      key={activeCall.callId}
      className="pointer-events-none fixed inset-below-chrome z-100 flex items-start justify-end bg-transparent px-4 pt-[max(1rem,var(--safe-area-top,0px))] pb-[max(1rem,var(--safe-area-bottom,0px))]"
    >
      <p role="alert" aria-live="assertive" className="sr-only">
        {announces &&
          `Incoming call from ${activeCaller.displayName}.${
            window.matchMedia?.("(pointer: coarse)").matches
              ? ""
              : " Press F8 to answer or decline."
          }`}
      </p>
      <Presence.Presence present={dialogOpen}>
        <div
          ref={setCard}
          role="dialog"
          aria-live="off"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          tabIndex={-1}
          onFocus={({ currentTarget, relatedTarget }) => {
            if (
              relatedTarget instanceof HTMLElement &&
              !currentTarget.contains(relatedTarget)
            )
              returnFocusRef.current = relatedTarget;
          }}
          onBlur={({ currentTarget, relatedTarget }) => {
            if (relatedTarget && !currentTarget.contains(relatedTarget))
              setPausesTraps(false);
          }}
          data-state={dialogOpen ? "open" : "closed"}
          data-incoming-call=""
          inert={!dialogOpen}
          style={tintStyle}
          className="pointer-events-auto w-80 max-w-full overflow-hidden rounded-[2px] border border-line-strong border-t-2 border-t-ink-1 bg-ply-3 shadow-modal focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-focus! animate-in fade-in slide-in-from-top-2 duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out"
        >
          {pausesTraps && (
            <FocusScope
              onMountAutoFocus={(event) => {
                event.preventDefault();
                card?.focus();
              }}
              onUnmountAutoFocus={(event) => event.preventDefault()}
            />
          )}
          {/* The caller as a tile: their colour, their avatar, the ring. */}
          <div
            className={cn(
              "flex items-center gap-3 border-b border-line p-4",
              TILE_SURFACE,
            )}
          >
            <TileAvatar
              name={activeCaller.displayName}
              avatar={activeCaller.avatarUrl}
              avatarDisplay={activeCaller.avatarDisplay}
              sizeClassName="size-10"
              initialClassName="text-ui-md"
              ringing={dialogOpen}
            />
            <div className="min-w-0 flex-1">
              <h2
                id={titleId}
                className="truncate font-display [font-optical-sizing:auto] text-[18px] leading-6 font-extrabold tracking-[-0.02em] text-ink-1"
              >
                <InlineEmojiText text={activeCaller.displayName} />
              </h2>
              <p
                id={descriptionId}
                className="mt-0.5 flex text-[11px] leading-[14px] text-ink-2"
              >
                <LedLabel state="idle">Incoming voice call</LedLabel>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 p-3">
            <Button
              variant="danger"
              size="lg"
              onClick={handleDecline}
              className="flex-1"
            >
              <Icon name="disconnect" size="sm" />
              Decline
            </Button>
            <Button
              size="lg"
              // The talk-green key is a solid C1 key: the notch cap is the
              // primary's, and it paints the fill through --key-fill.
              notch={false}
              onClick={handleAccept}
              className={cn("flex-1", CALL_ACCEPT)}
            >
              <Icon name="call" state="active" size="sm" />
              Accept
            </Button>
          </div>
        </div>
      </Presence.Presence>
    </Portal.Root>
  );
}
