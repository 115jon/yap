import { accountIsCurrent, accountSignal } from "@/lib/auth-state";
import { toast } from "@/components/ui/toast";
import { apiGet, apiPost, apiUpload } from "@/lib/api-client";
import {
  describeApiError,
  isTooLargeError,
  serverUploadLimit,
} from "@/lib/api-errors";
import {
  EMBED_PREFETCH_DEBOUNCE_MS,
  findPrefetchableUrls,
  prefetchEmbeds,
} from "@/lib/embed-prefetch";
import { parseCustomEmojiToken } from "@/lib/emoji";
import { compressImageForUpload } from "@/lib/image-compress";
import {
  MAX_GIF_UPLOAD_BYTES,
  type GifPickerItem,
  type GifPickerMediaType,
} from "@/lib/gif-picker";
import type { Message, User } from "@/lib/types";
import { useMyEntitlement } from "@/hooks/useEntitlement";
import {
  localStorageResumeStore,
  multipartResumeKey,
  uploadInParts,
} from "@/lib/multipart-upload";
import { createApiMultipartTransport } from "@/lib/multipart-upload-transport";
import {
  clientUploadLimitFor,
  partitionBySize,
  usesMultipartUpload,
} from "@/lib/upload-limits";
import { COMPOSER_RESTORE_EVENT } from "@/stores/chat-actions";
import { anySignal } from "@/lib/any-signal";
import { useChatStore } from "@/stores/chat-store";
import {
  draftSignal,
  readDraft,
  updateDraft,
  useDraft,
  type DraftUpdate,
} from "@/stores/composer-drafts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import {
  allocateComposerCustomEmojiPlaceholder,
  expandComposerCustomEmojiPlaceholders,
  pruneComposerCustomEmojiMap,
  replaceTextRange,
  type ComposerCustomEmojiMap,
} from "./message-input-utils";

/**
 * The composer field's floor, in px: one line of text plus its vertical
 * padding (13+22+13 desktop, 12+24+12 phone). Matches the 48px slot keys and
 * the plate's `min-h-12`. Heights are set inline, so this must not drift.
 */
const COMPOSER_MIN_HEIGHT_PX = 48;
const COMPOSER_MAX_HEIGHT_PX = 200;

/**
 * Saved chunked-upload ids, so a Retry or a reload resumes a big file.
 *
 * Deliberately no abort on `pagehide`: it fires for a reload and a bfcache
 * navigation too, which are exactly the cases resume is for, and a tab
 * close can't be told apart from them. An upload a closed tab leaves behind
 * costs nothing for long: the server expires open uploads idle for an hour
 * and, at the per-user cap, aborts the least recently active one to make
 * room for a new file.
 */
const chunkedUploadResumeStore = localStorageResumeStore();

/** How often a chunked upload's progress may re-render the tray. */
const PROGRESS_RENDER_INTERVAL_MS = 100;

export interface UploadedFile {
  id: string;
  url: string;
  filename: string;
  content_type: string;
  size: number;
  is_nsfw?: boolean;
  previewUrl?: string;
}

export interface PendingUpload {
  owner?: AbortSignal;
  tempId: string;
  file: File;
  /**
   * 0..1 once a transport reports it. Chunked uploads (files at or over
   * MULTIPART_THRESHOLD) do; a single-request `fetch` can't, so it stays 0.
   */
  progress: number;
  /** Bytes sent so far, for chunked uploads ("12.0 / 150.0 MB"). */
  loaded?: number;
  previewUrl?: string;
  abortController: AbortController;
  /** Set when the upload failed: the tile stays with a Retry instead of vanishing. */
  error?: string;
  /**
   * Set when the server answered 413 anyway: the limit it named (or the
   * client's, when it named none). The tile becomes a "turned away" card.
   */
  serverLimit?: number;
}

/** A file over the attachment limit: it stays in the tray as a card. */
export interface OversizedFile {
  id: string;
  name: string;
  size: number;
}

/**
 * The files held back from the tray as too big, and how many files from the
 * same drops still went up ("The other 2 will still send").
 */
export interface OversizedBatch {
  files: OversizedFile[];
  fits: number;
}

export interface UploadedFileInfo {
  id: string;
  url: string;
  filename: string;
  content_type: string;
  size: number;
  is_nsfw?: boolean;
  previewUrl?: string;
}

export interface MessageInputState {
  showEmoji: boolean;
  showGifPicker: boolean;
  gifPickerMediaType: GifPickerMediaType;
  mentionQuery: { text: string; startPos: number; endPos: number } | null;
  mentionIndex: number;
  hoveredMention: string | null;
  mentionTooltipPos: { left: number; top: number };
}

function getGifFilenameExtension(
  contentType: GifPickerItem["send"]["contentType"],
): string {
  if (contentType === "video/mp4") return "mp4";
  if (contentType === "image/apng") return "apng";
  if (contentType === "image/webp") return "webp";
  if (contentType === "image/png") return "png";
  return "gif";
}

const NOTHING_OPEN: MessageInputState = {
  showEmoji: false,
  showGifPicker: false,
  gifPickerMediaType: "gifs",
  mentionQuery: null,
  mentionIndex: 0,
  hoveredMention: null,
  mentionTooltipPos: { left: 0, top: 0 },
};

export function useMessageInput({
  channelId,
  onSend,
  onTyping,
  replyTo,
  onCancelReply,
}: {
  channelId: string;
  onSend: (
    content: string,
    replyToId?: string,
    attachmentIds?: string[],
    uploadedFiles?: UploadedFileInfo[],
    nsfwAttachmentIds?: string[],
  ) => void;
  onTyping: () => void;
  replyTo?: Message | null;
  onCancelReply?: () => void;
}) {
  const [
    {
      showEmoji,
      showGifPicker,
      gifPickerMediaType,
      mentionQuery,
      mentionIndex,
      hoveredMention,
      mentionTooltipPos,
    },
    setLocalState,
  ] = useReducer(
    (
      state: MessageInputState,
      payload:
        | Partial<MessageInputState>
        | ((prev: MessageInputState) => Partial<MessageInputState>),
    ) => {
      const updates = typeof payload === "function" ? payload(state) : payload;
      const keys = Object.keys(updates) as (keyof MessageInputState)[];
      // Nothing changed (a hover that stays on the same chip, a scroll with no
      // tooltip open): keep the state object so React skips the render.
      if (keys.every((key) => Object.is(state[key], updates[key]))) {
        return state;
      }
      return { ...state, ...updates };
    },
    NOTHING_OPEN,
  );
  const [openIn, setOpenIn] = useState(channelId);
  if (openIn !== channelId) {
    setOpenIn(channelId);
    setLocalState(NOTHING_OPEN);
  }

  const {
    value,
    uploadedFiles,
    pendingUploads,
    oversized,
    composerCustomEmojiMap,
  } = useDraft(channelId);
  const setDraft = useCallback(
    (update: DraftUpdate) => updateDraft(channelId, update),
    [channelId],
  );

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const hadFocusRef = useRef(false);
  // Each channel has its own textarea, so undo and an unfinished composition
  // can't cross over. The one that goes says whether it had the focus.
  const setTextarea = useCallback((ta: HTMLTextAreaElement | null) => {
    if (!ta)
      hadFocusRef.current = document.activeElement === textareaRef.current;
    textareaRef.current = ta;
  }, []);
  const twinRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastTypingRef = useRef(0);
  const handleFileUploadRef = useRef<
    ((files: FileList | File[]) => void) | null
  >(null);

  const members = useChatStore((s) => s.members);
  const attachmentLimit = clientUploadLimitFor(
    useMyEntitlement(),
    "attachment",
  );

  const handleScroll = useCallback(() => {
    if (textareaRef.current && twinRef.current) {
      twinRef.current.scrollTop = textareaRef.current.scrollTop;
    }
    // The tooltip is anchored to viewport coordinates measured on hover, so
    // anything that moves the chips under it must drop it.
    setLocalState({ hoveredMention: null });
  }, []);

  const syncHeight = useCallback(() => {
    const ta = textareaRef.current;
    if (ta) {
      // Hold the box while measuring: collapsing it would lengthen the message
      // list for one layout, which scrolls the list and loses its bottom.
      const box = ta.parentElement;
      if (box) box.style.height = `${box.offsetHeight}px`;
      ta.style.height = `${COMPOSER_MIN_HEIGHT_PX}px`;
      const newHeight = ta.value
        ? Math.min(ta.scrollHeight, COMPOSER_MAX_HEIGHT_PX)
        : COMPOSER_MIN_HEIGHT_PX;
      ta.style.height = newHeight + "px";
      if (box) box.style.height = "";
      if (twinRef.current) {
        twinRef.current.style.height = newHeight + "px";
      }
    }
  }, []);

  // Opens the channel's draft: the box fits it, the caret is at its end. No
  // focus on touch, where it could open the keyboard.
  useLayoutEffect(() => {
    lastTypingRef.current = 0;
    const ta = textareaRef.current;
    if (!ta) return;
    if (ta.value) {
      syncHeight();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      if (ta.style.height === `${COMPOSER_MAX_HEIGHT_PX}px`) {
        ta.scrollTop = ta.scrollHeight;
      }
    } else if (twinRef.current) {
      twinRef.current.style.height = "";
    }
    if (
      hadFocusRef.current &&
      !window.matchMedia?.("(pointer: coarse)").matches
    ) {
      ta.focus();
    }
  }, [channelId, syncHeight]);

  const hasText = value.length > 0;
  useEffect(() => {
    // The empty composer already has a one-line height in CSS.
    if (!hasText) return;
    const observed = textareaRef.current?.parentElement;
    if (!observed || typeof ResizeObserver === "undefined") return;

    let width: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const nextWidth = entry?.contentRect.width;
      if (nextWidth === undefined || nextWidth === width) return;
      width = nextWidth;
      syncHeight();
    });
    observer.observe(observed);
    return () => observer.disconnect();
  }, [hasText, syncHeight]);

  const hoveredMember = hoveredMention
    ? members.find(
        (m: any) =>
          m.user.username.toLowerCase() === hoveredMention.toLowerCase(),
      )
    : null;

  const mentionCandidates = useMemo(() => {
    if (!mentionQuery) return [];
    const query = mentionQuery.text.toLowerCase();
    const matches: User[] = [];
    for (const { user } of members) {
      if (!user.username.toLowerCase().includes(query)) continue;
      matches.push(user);
      if (matches.length === 5) break;
    }
    return matches;
  }, [members, mentionQuery]);

  const updateMentionQuery = useCallback(
    (textValue: string, selectionStart: number) => {
      const textBeforeCursor = textValue.slice(0, selectionStart);
      const lastAtPos = textBeforeCursor.lastIndexOf("@");

      if (lastAtPos !== -1) {
        if (lastAtPos === 0 || /\s/.test(textBeforeCursor[lastAtPos - 1])) {
          // Don't trigger mention autocomplete if the @ is inside a URL
          const before = textValue.slice(0, lastAtPos);
          const lastSpace = Math.max(
            before.lastIndexOf(" "),
            before.lastIndexOf("\n"),
            before.lastIndexOf("\t"),
          );
          const tokenStart = lastSpace + 1;
          const token = textValue.slice(tokenStart).split(/\s/)[0];
          if (/^https?:\/\//i.test(token)) {
            setLocalState({ mentionQuery: null });
            return;
          }

          const queryText = textBeforeCursor.slice(lastAtPos + 1);
          if (!/\s/.test(queryText)) {
            setLocalState({
              mentionQuery: {
                text: queryText,
                startPos: lastAtPos,
                endPos: selectionStart,
              },
            });
            setLocalState({ mentionIndex: 0 });
            return;
          }
        }
      }
      setLocalState({ mentionQuery: null });
    },
    [],
  );

  const applyComposerEdit = useCallback(
    (
      replacement: string,
      options?: {
        start?: number;
        end?: number;
        nextState?: Partial<MessageInputState>;
        composerCustomEmojiMap?: ComposerCustomEmojiMap;
      },
    ) => {
      const ta = textareaRef.current;
      const start = options?.start ?? ta?.selectionStart ?? value.length;
      const end = options?.end ?? ta?.selectionEnd ?? start;
      const next = replaceTextRange(value, replacement, start, end);
      const resolvedComposerCustomEmojiMap = pruneComposerCustomEmojiMap(
        next.value,
        options?.composerCustomEmojiMap ?? composerCustomEmojiMap,
      );

      setDraft({
        value: next.value,
        composerCustomEmojiMap: resolvedComposerCustomEmojiMap,
      });
      setLocalState(options?.nextState ?? {});

      requestAnimationFrame(() => {
        if (!ta || textareaRef.current !== ta) return;

        ta.focus();
        ta.setSelectionRange(next.cursor, next.cursor);
        syncHeight();
        updateMentionQuery(next.value, next.cursor);
      });

      return next;
    },
    [composerCustomEmojiMap, setDraft, syncHeight, updateMentionQuery, value],
  );

  const handleInput = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      setDraft({
        value: e.target.value,
        composerCustomEmojiMap: pruneComposerCustomEmojiMap(
          e.target.value,
          composerCustomEmojiMap,
        ),
      });
      setLocalState({ hoveredMention: null });
      syncHeight();

      const now = Date.now();
      if (now - lastTypingRef.current > 3000) {
        lastTypingRef.current = now;
        onTyping();
      }

      updateMentionQuery(e.target.value, e.target.selectionStart);
    },
    [
      composerCustomEmojiMap,
      onTyping,
      setDraft,
      updateMentionQuery,
      syncHeight,
    ],
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLTextAreaElement>) => {
      const ta = textareaRef.current;
      if (!ta) return;

      ta.style.setProperty("pointer-events", "none", "important");
      const el = document.elementFromPoint(e.clientX, e.clientY);
      ta.style.removeProperty("pointer-events");

      const username = el?.getAttribute("data-mention");
      if (el && username) {
        const rect = el.getBoundingClientRect();
        const left = rect.left + rect.width / 2;
        const top = rect.top;
        setLocalState((prev: MessageInputState) =>
          prev.hoveredMention === username &&
          prev.mentionTooltipPos.left === left &&
          prev.mentionTooltipPos.top === top
            ? {}
            : { hoveredMention: username, mentionTooltipPos: { left, top } },
        );
        return;
      }
      setLocalState({ hoveredMention: null });
    },
    [],
  );

  const doSend = useCallback(() => {
    const hasContent = value.trim();
    const hasFiles = uploadedFiles.length > 0;
    if (hasContent || hasFiles) {
      const attachmentIds =
        uploadedFiles.length > 0 ? uploadedFiles.map((f) => f.id) : undefined;
      const fileInfos = uploadedFiles.length > 0 ? uploadedFiles : undefined;
      const nsfwAttachmentIds = uploadedFiles
        .filter((file) => file.is_nsfw)
        .map((file) => file.id);
      const content = value.trim() || (hasFiles ? " " : "");
      onSend(
        expandComposerCustomEmojiPlaceholders(content, composerCustomEmojiMap),
        replyTo?.id,
        attachmentIds,
        fileInfos,
        nsfwAttachmentIds.length > 0 ? nsfwAttachmentIds : undefined,
      );
      setDraft({
        value: "",
        uploadedFiles: [],
        oversized: null,
        composerCustomEmojiMap: {},
      });
      uploadedFiles.forEach((f) => {
        if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
      });
      lastTypingRef.current = 0;
      setLocalState({ mentionQuery: null, hoveredMention: null });
      if (textareaRef.current) {
        textareaRef.current.style.height = `${COMPOSER_MIN_HEIGHT_PX}px`;
      }
      if (twinRef.current) {
        twinRef.current.style.height = `${COMPOSER_MIN_HEIGHT_PX}px`;
      }
      // Sending from the phone key (or a keyboard-focused button) must not
      // strand focus on a control that is about to unmount.
      textareaRef.current?.focus();
    }
  }, [composerCustomEmojiMap, onSend, replyTo, setDraft, uploadedFiles, value]);

  const getValidMentions = useCallback(() => {
    const regex = /@([a-zA-Z0-9_]+)/g;
    const mentions: { start: number; end: number; username: string }[] = [];
    let match;
    while ((match = regex.exec(value)) !== null) {
      // Skip @mentions that are part of a URL (e.g. tiktok.com/@user/...)
      const before = value.slice(0, match.index);
      const lastSpace = Math.max(
        before.lastIndexOf(" "),
        before.lastIndexOf("\n"),
        before.lastIndexOf("\t"),
      );
      const tokenStart = lastSpace + 1;
      const token = value.slice(tokenStart).split(/\s/)[0];
      if (/^https?:\/\//i.test(token)) continue;

      const username = match[1];
      const isMember = members.some(
        (m: any) => m.user.username.toLowerCase() === username.toLowerCase(),
      );
      if (isMember) {
        mentions.push({
          start: match.index,
          end: match.index + match[0].length,
          username,
        });
      }
    }
    return mentions;
  }, [value, members]);

  const enforceAtomicMentions = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;

    let newStart = start;
    let newEnd = end;
    let changed = false;

    for (const m of getValidMentions()) {
      if (start > m.start && start <= m.end && start === end) {
        const middle = m.start + (m.end - m.start) / 2;
        if (start < middle) {
          newStart = m.start;
          newEnd = m.start;
        } else {
          newStart = value[m.end] === " " ? m.end + 1 : m.end;
          newEnd = newStart;
        }
        changed = true;
      } else if (start > m.start && start < m.end) {
        newStart = m.start;
        changed = true;
      }

      if (end > m.start && end < m.end) {
        const newPos = value[m.end] === " " ? m.end + 1 : m.end;
        newEnd = newPos;
        changed = true;
      }
    }

    if (changed) {
      ta.setSelectionRange(newStart, newEnd);
    }
  }, [getValidMentions, value]);

  const insertMention = useCallback(
    (user: User) => {
      if (!mentionQuery) return;

      applyComposerEdit(`@${user.username} `, {
        start: mentionQuery.startPos,
        end: mentionQuery.endPos,
        nextState: { mentionQuery: null },
      });
    },
    [applyComposerEdit, mentionQuery],
  );

  const insertEmoji = useCallback(
    (emoji: string) => {
      const customEmoji = parseCustomEmojiToken(emoji);
      if (customEmoji) {
        const placeholder = allocateComposerCustomEmojiPlaceholder(
          value,
          composerCustomEmojiMap,
        );

        applyComposerEdit(placeholder, {
          composerCustomEmojiMap: {
            ...composerCustomEmojiMap,
            [placeholder]: {
              id: customEmoji.id,
              shortcode: customEmoji.shortcode,
            },
          },
        });
        return;
      }

      applyComposerEdit(emoji);
    },
    [applyComposerEdit, composerCustomEmojiMap, value],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // An IME is mid-composition: Enter/Tab/arrows/Escape belong to its
      // candidate window (keyCode 229 covers Safari's keydown-after-end).
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      const ta = textareaRef.current;

      if (e.key === "ArrowLeft" && ta) {
        const cursor = ta.selectionStart;
        if (cursor === ta.selectionEnd) {
          const m = getValidMentions().find(
            (m) =>
              cursor === m.end ||
              (cursor === m.end + 1 && value[m.end] === " "),
          );
          if (m) {
            e.preventDefault();
            ta.setSelectionRange(m.start, m.start);
            return;
          }
        }
      }

      if (e.key === "ArrowRight" && ta) {
        const cursor = ta.selectionStart;
        if (cursor === ta.selectionEnd) {
          const m = getValidMentions().find((m) => cursor === m.start);
          if (m) {
            e.preventDefault();
            const newPos = value[m.end] === " " ? m.end + 1 : m.end;
            ta.setSelectionRange(newPos, newPos);
            return;
          }
        }
      }

      if (e.key === "Backspace" && ta) {
        const cursor = ta.selectionStart;
        if (cursor === ta.selectionEnd && cursor > 0) {
          const mentions = getValidMentions();
          const m = mentions.find(
            (m) =>
              cursor === m.end ||
              (cursor === m.end + 1 && value[m.end] === " "),
          );

          if (m) {
            e.preventDefault();
            applyComposerEdit("", {
              start: m.start,
              end: cursor,
              nextState: { mentionQuery: null },
            });
            return;
          }
        }
      }

      if (mentionQuery && mentionCandidates.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setLocalState((prev: { mentionIndex: number }) => ({
            mentionIndex: (prev.mentionIndex + 1) % mentionCandidates.length,
          }));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setLocalState((prev: { mentionIndex: number }) => ({
            mentionIndex:
              (prev.mentionIndex - 1 + mentionCandidates.length) %
              mentionCandidates.length,
          }));
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          insertMention(mentionCandidates[mentionIndex]);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setLocalState({ mentionQuery: null });
          return;
        }
      }

      if (e.key === "Escape" && replyTo) {
        e.preventDefault();
        onCancelReply?.();
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        doSend();
        return;
      }
      if (e.key === "ArrowUp" && !value.trim()) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("edit-last-message"));
      }
    },
    [
      applyComposerEdit,
      doSend,
      replyTo,
      onCancelReply,
      value,
      mentionQuery,
      mentionCandidates,
      mentionIndex,
      insertMention,
      getValidMentions,
    ],
  );

  const handleFileUpload = useCallback(
    async (files: FileList | File[], owner = accountSignal()) => {
      const draft = draftSignal(channelId);
      // Files over the limit never upload: they stay in the tray as a card
      // (the toobig spec). The rest of the same drop still goes up.
      const { fits, tooBig } = partitionBySize(
        Array.from(files),
        attachmentLimit,
      );
      if (tooBig.length > 0) {
        setDraft((prev) => ({
          oversized: {
            files: [
              ...(prev.oversized?.files ?? []),
              ...tooBig.map((file) => ({
                id: crypto.randomUUID(),
                name: file.name,
                size: file.size,
              })),
            ],
            fits: (prev.oversized?.fits ?? 0) + fits.length,
          },
        }));
      }

      for (const original of fits) {
        // A JPEG or PNG over 2 MB goes up re-encoded, at most 2560 px.
        if (!accountIsCurrent(owner)) return;
        const file = await compressImageForUpload(original);
        if (!accountIsCurrent(owner) || draft.aborted) return;
        const tempId = crypto.randomUUID();
        const previewUrl =
          file.type.startsWith("image/") || file.type.startsWith("video/")
            ? URL.createObjectURL(file)
            : undefined;
        const abortController = new AbortController();
        const { signal, release } = anySignal([
          abortController.signal,
          owner,
          draft,
        ]);

        const pending: PendingUpload = {
          owner,
          tempId,
          file,
          progress: 0,
          previewUrl,
          abortController,
        };
        setDraft((prev) => ({
          pendingUploads: [...prev.pendingUploads, pending],
        }));

        let failure: string | null = null;
        let serverLimit: number | undefined;
        try {
          type UploadResponse = {
            id: string;
            file_url: string;
            file_name: string;
            file_size: number;
            content_type: string;
          };
          let data: UploadResponse;
          if (usesMultipartUpload(file.size)) {
            // Big files go up in parts, with real progress and resume.
            let lastRender = 0;
            data = await uploadInParts(file, {
              transport: createApiMultipartTransport(channelId),
              resumeKey: multipartResumeKey(channelId, file),
              store: chunkedUploadResumeStore,
              signal,
              onProgress: ({ loaded, total }) => {
                const now = Date.now();
                if (
                  loaded < total &&
                  now - lastRender < PROGRESS_RENDER_INTERVAL_MS
                ) {
                  return;
                }
                lastRender = now;
                setDraft((prev) => ({
                  pendingUploads: prev.pendingUploads.map((p) =>
                    p.tempId === tempId
                      ? {
                          ...p,
                          loaded,
                          progress: total > 0 ? loaded / total : 0,
                        }
                      : p,
                  ),
                }));
              },
            });
          } else {
            const formData = new FormData();
            formData.append("file", file);
            data = await apiUpload<UploadResponse>(
              `/api/channels/${channelId}/messages/upload`,
              formData,
              { signal },
            );
          }

          if (!accountIsCurrent(owner) || draft.aborted)
            throw new DOMException("Draft dropped", "AbortError");
          setDraft((prev) => ({
            uploadedFiles: [
              ...prev.uploadedFiles,
              {
                id: data.id,
                url: data.file_url,
                filename: data.file_name,
                content_type: file.type || data.content_type,
                size: data.file_size,
                previewUrl,
              },
            ],
          }));
        } catch (err) {
          if (
            signal.aborted ||
            !accountIsCurrent(owner) ||
            (err as Error).name === "AbortError"
          ) {
            if (previewUrl) URL.revokeObjectURL(previewUrl);
          } else {
            // Keep the tile (and its preview) so the file can be retried.
            console.error("Upload failed:", err);
            failure = describeApiError(err, "upload that file", {
              uploadLimitBytes: attachmentLimit,
            });
            if (isTooLargeError(err)) {
              serverLimit = serverUploadLimit(err) ?? attachmentLimit;
            }
          }
        } finally {
          release();
          const failed = failure;
          setDraft((prev) => ({
            pendingUploads: failed
              ? prev.pendingUploads.map((p) =>
                  p.tempId === tempId
                    ? { ...p, error: failed, serverLimit }
                    : p,
                )
              : prev.pendingUploads.filter((p) => p.tempId !== tempId),
          }));
        }
      }
    },
    [attachmentLimit, channelId, setDraft],
  );

  handleFileUploadRef.current = handleFileUpload;

  useEffect(() => {
    const handler = (e: Event) => {
      const files = (e as CustomEvent).detail as FileList;
      handleFileUploadRef.current?.(files);
    };
    window.addEventListener("drop-files", handler);
    return () => window.removeEventListener("drop-files", handler);
  }, []);

  // A failed send was deleted (`COMPOSER_RESTORE_EVENT`, detail
  // `{ channelId, content }`): put its text back in its own channel, but only
  // if nothing is typed there, so nothing is overwritten. `placed`: it is there
  // already, with its files and reply.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (
        e as CustomEvent<
          { channelId?: string; content?: string; placed?: boolean } | undefined
        >
      ).detail;
      if (!detail?.content || !detail.channelId) return;
      const content = detail.content;
      if (!detail.placed) {
        if (readDraft(detail.channelId).value.trim().length > 0) return;
        updateDraft(detail.channelId, { value: content });
      }
      e.preventDefault();
      if (detail.channelId !== channelId) return;
      setLocalState({ mentionQuery: null });
      const ta = textareaRef.current;
      requestAnimationFrame(() => {
        if (!ta || textareaRef.current !== ta) return;
        ta.focus();
        ta.setSelectionRange(content.length, content.length);
        syncHeight();
      });
    };
    window.addEventListener(COMPOSER_RESTORE_EVENT, handler);
    return () => window.removeEventListener(COMPOSER_RESTORE_EVENT, handler);
  }, [channelId, syncHeight]);

  // Choosing a reply focuses the box; opening a channel that kept one doesn't.
  const lastReplyRef = useRef({ channelId, replyTo });
  useEffect(() => {
    const last = lastReplyRef.current;
    lastReplyRef.current = { channelId, replyTo };
    if (replyTo && last.channelId === channelId && last.replyTo !== replyTo) {
      textareaRef.current?.focus();
    }
  }, [channelId, replyTo]);

  const cancelUpload = useCallback(
    (tempId: string) => {
      setDraft((prev) => {
        const item = prev.pendingUploads.find((p) => p.tempId === tempId);
        if (item) {
          item.abortController.abort();
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        }
        return {
          pendingUploads: prev.pendingUploads.filter(
            (p) => p.tempId !== tempId,
          ),
        };
      });
    },
    [setDraft],
  );

  /** Re-run a failed upload: the failed tile is replaced by a fresh one. */
  const retryUpload = useCallback(
    (tempId: string) => {
      const failed = readDraft(channelId).pendingUploads.find(
        (p) => p.tempId === tempId,
      );
      if (!failed) return;
      if (failed.previewUrl) URL.revokeObjectURL(failed.previewUrl);
      setDraft((prev) => ({
        pendingUploads: prev.pendingUploads.filter((p) => p.tempId !== tempId),
      }));
      if (failed.owner && accountIsCurrent(failed.owner))
        void handleFileUpload([failed.file], failed.owner);
    },
    [channelId, handleFileUpload, setDraft],
  );

  /** Drop one too-big card; the last one clears the batch. */
  const removeOversized = useCallback(
    (id: string) => {
      setDraft((prev) => {
        const files = prev.oversized?.files.filter((f) => f.id !== id) ?? [];
        return {
          oversized:
            files.length > 0 && prev.oversized
              ? { ...prev.oversized, files }
              : null,
        };
      });
    },
    [setDraft],
  );

  /** "Remove the big ones": every too-big card goes. */
  const clearOversized = useCallback(() => {
    setDraft({ oversized: null });
  }, [setDraft]);

  /** "Choose another": drop the card and open the file picker. */
  const replaceOversized = useCallback(
    (id: string) => {
      removeOversized(id);
      fileInputRef.current?.click();
    },
    [removeOversized],
  );

  const removeUploadedFile = useCallback(
    (id: string) => {
      setDraft((prev) => {
        const f = prev.uploadedFiles.find((x) => x.id === id);
        if (f?.previewUrl) URL.revokeObjectURL(f.previewUrl);
        return { uploadedFiles: prev.uploadedFiles.filter((f) => f.id !== id) };
      });
    },
    [setDraft],
  );

  const toggleUploadedFileSensitive = useCallback(
    (id: string) => {
      setDraft((prev) => ({
        uploadedFiles: prev.uploadedFiles.map((file) =>
          file.id === id ? { ...file, is_nsfw: !file.is_nsfw } : file,
        ),
      }));
    },
    [setDraft],
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      if (e.clipboardData.files && e.clipboardData.files.length > 0) {
        e.preventDefault();
        handleFileUpload(e.clipboardData.files);
        return;
      }
      // A pasted link is complete: start resolving its embed now, so it is
      // ready (and sent with the message) by the time Enter is pressed.
      const pasted = e.clipboardData.getData("text/plain");
      if (pasted) {
        void prefetchEmbeds(findPrefetchableUrls(pasted, { pasted: true }));
      }
    },
    [handleFileUpload],
  );

  // A typed link counts once the user types past it.
  useEffect(() => {
    if (!value.includes("http")) return;
    const timer = setTimeout(() => {
      void prefetchEmbeds(findPrefetchableUrls(value));
    }, EMBED_PREFETCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value]);

  const handleGifSelect = useCallback(
    async (gif: GifPickerItem) => {
      const ta = textareaRef.current;
      try {
        const data = await apiPost<
          {
            id: string;
            file_url: string;
            file_name: string;
            file_size: number;
            content_type: string;
          },
          {
            source_url: string;
            filename: string;
            content_type: string;
            provider: GifPickerItem["provider"];
            size_bytes: number;
          }
        >(`/api/channels/${channelId}/messages/gif`, {
          source_url: gif.send.url,
          filename: `${gif.mediaType || "gif"}_${gif.id}.${getGifFilenameExtension(gif.send.contentType)}`,
          content_type: gif.send.contentType,
          provider: gif.provider,
          size_bytes: gif.send.sizeBytes,
        });

        const gifFile: UploadedFileInfo = {
          id: data.id,
          url: data.file_url,
          filename: data.file_name,
          content_type: data.content_type,
          size: data.file_size,
        };

        if (gif.provider === "klipy") {
          void apiGet(
            `/api/gifs?mode=register-share&provider=klipy&id=${encodeURIComponent(gif.id)}${gif.query ? `&q=${encodeURIComponent(gif.query)}` : ""}`,
          ).catch(() => undefined);
        }

        onSend(" ", replyTo?.id, [gifFile.id], [gifFile]);
        // Answered after a switch: the box here is another channel's.
        if (textareaRef.current !== ta) return;
        setLocalState({ showGifPicker: false, gifPickerMediaType: "gifs" });
        ta?.focus();
      } catch (error) {
        console.error("GIF send failed:", error);
        toast.error(
          describeApiError(error, "send that GIF", {
            uploadLimitBytes: MAX_GIF_UPLOAD_BYTES,
          }),
          {
            id: "rm-gif-send",
            account: true,
          },
        );
      }
    },
    [channelId, onSend, replyTo?.id],
  );

  return {
    value,
    showEmoji,
    showGifPicker,
    gifPickerMediaType,
    uploadedFiles,
    pendingUploads,
    oversized,
    composerCustomEmojiMap,
    mentionQuery,
    mentionIndex,
    hoveredMention,
    mentionTooltipPos,
    setLocalState,
    textareaRef: setTextarea,
    twinRef,
    fileInputRef,
    hoveredMember,
    mentionCandidates,
    handleScroll,
    handleInput,
    handleMouseMove,
    doSend,
    insertEmoji,
    enforceAtomicMentions,
    insertMention,
    handleKeyDown,
    handleFileUpload,
    cancelUpload,
    retryUpload,
    removeUploadedFile,
    removeOversized,
    clearOversized,
    replaceOversized,
    toggleUploadedFileSensitive,
    handlePaste,
    handleGifSelect,
  };
}
