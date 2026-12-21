"use client";

/**
 * The pieces of a voice-join card (components/ui/toast.tsx, kind `join`):
 * the face stack, the two lines, and `showVoiceJoin`, which turns the pure
 * decision (lib/voice-join-notify.ts) into a toast.
 */

import * as React from "react";

import { Avatar } from "@/components/ui/avatar";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import {
  VOICE_JOIN_ACTION_EVENT,
  voiceJoinOpenLabel,
  voiceJoinToastId,
  type VoiceJoinAction,
  type VoiceJoinActionDetail,
  type VoiceJoinCopy,
  type VoiceJoinPerson,
  type VoiceJoinSentence,
} from "@/lib/voice-join-notify";
import { cn } from "@/lib/utils";

/**
 * Up to three square faces, first joiner on top, each later one 6px under the
 * previous with a 2px cut in the card's own ply. Never a "+N" chip. A face
 * that arrives after the stack was drawn slides in; the ones already there
 * stay where they are.
 */
export function VoiceJoinFaces({
  people,
}: {
  people: readonly Pick<VoiceJoinPerson, "id" | "name" | "avatarUrl">[];
}) {
  const initial = React.useRef<Set<string> | null>(null);
  initial.current ??= new Set(people.map((person) => person.id));
  const first = initial.current;
  return (
    <span
      data-slot="join-faces"
      className="flex shrink-0 items-center"
      aria-hidden="true"
    >
      {people.map((person, index) => (
        <Avatar
          key={person.id}
          src={person.avatarUrl}
          name={person.name}
          size={24}
          style={{ zIndex: people.length - index }}
          className={cn(
            "shadow-[0_0_0_2px_var(--toast-ply,var(--ply-3))] transition-shadow duration-(--dur-1) ease-out",
            index > 0 && "-ml-1.5",
            !first.has(person.id) && "rm-join-face-in",
          )}
        />
      ))}
    </span>
  );
}

/**
 * Line 1: the names sentence. Only the names shorten; " and ", "{n} others"
 * and " joined" never clip.
 */
export function VoiceJoinLine1({ sentence }: { sentence: VoiceJoinSentence }) {
  const [first, second] = sentence.names;
  return (
    <span className="flex min-w-0 whitespace-pre">
      <span className="min-w-0 truncate">{first}</span>
      {sentence.joiner ? (
        <span className="shrink-0">{sentence.joiner}</span>
      ) : null}
      {second !== undefined ? (
        <span className="min-w-0 truncate">{second}</span>
      ) : null}
      <span className="shrink-0">{sentence.tail}</span>
    </span>
  );
}

/** Line 2: the voice glyph, the channel, and the server when it is not this one. */
export function VoiceJoinLine2({
  channel,
  server,
}: {
  channel: string;
  server: string | null;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon
        name="voiceChannel"
        size="sm"
        className="size-3.5 shrink-0 text-ink-3"
      />
      <span className={cn("truncate", server ? "shrink-[2]" : "min-w-0")}>
        {channel}
      </span>
      {server ? (
        <span className="min-w-0 shrink-[4] truncate text-ink-3">
          {"· "}
          {server}
        </span>
      ) : null}
    </span>
  );
}

/** What a card's props are, for the live toast and the fixture specimens. */
export function voiceJoinCardProps(
  copy: VoiceJoinCopy,
  people: readonly VoiceJoinPerson[],
) {
  return {
    message: <VoiceJoinLine1 sentence={copy.line1} />,
    description: <VoiceJoinLine2 channel={copy.channel} server={copy.server} />,
    media: <VoiceJoinFaces people={people} />,
    openLabel: voiceJoinOpenLabel(copy),
  };
}

function emit(detail: VoiceJoinActionDetail) {
  window.dispatchEvent(new CustomEvent(VOICE_JOIN_ACTION_EVENT, { detail }));
}

/**
 * Shows, rewrites or dismisses a join card. `onClosed` is told when the card
 * goes by itself (timed out or dismissed), so the decision state forgets it.
 */
export function applyVoiceJoinAction(
  action: VoiceJoinAction,
  onClosed: (channelId: string) => void,
): void {
  if (action.kind === "dismiss") {
    toast.dismiss(action.id);
    return;
  }
  const { channelId, serverId } = action;
  const props = voiceJoinCardProps(action.copy, action.faces);
  toast.join(props.message, {
    id: voiceJoinToastId(channelId),
    description: props.description,
    media: props.media,
    openLabel: props.openLabel,
    account: true,
    onOpen: () => emit({ channelId, serverId, join: false }),
    action: action.canJoin
      ? {
          label: "Join",
          onClick: () => emit({ channelId, serverId, join: true }),
        }
      : undefined,
    onClose: () => onClosed(channelId),
  });
}
