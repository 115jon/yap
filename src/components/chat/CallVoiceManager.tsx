"use client";

// ============================================================================
// CallVoiceManager — Bridges useCallStore with useVoiceChannel
//
// When a call becomes active (status==="active" with a voiceRoomId),
// this component renders <ActiveCallSession> which calls useVoiceChannel
// with the call's voice room. The SFU state and handlers are synced to
// useCallVoiceStore so that DMCallRegion and UserPanel can consume them.
//
// When the call ends, unmounting <ActiveCallSession> triggers cleanup.
// ============================================================================

import { VoiceMediaManager } from "@/components/chat/VoiceMediaManager";
import { useVoiceChannel } from "@/hooks/useVoiceChannel";
import { useChatStore } from "@/stores/chat-store";
import { useCallStore } from "@/stores/useCallStore";
import { useCallVoiceStore } from "@/stores/useCallVoiceStore";
import { useEffect, useRef, useState } from "react";
import { consumeCallVideoJoin, getCallVideoJoin } from "./call-video-join";

/**
 * Top-level component — mount once in ChatPageClient.
 * Conditionally renders <ActiveCallSession> when a call is active.
 */
export function CallVoiceManager() {
  const status = useCallStore((s) => s.status);
  const voiceRoomId = useCallStore((s) => s.voiceRoomId);
  const channelId = useCallStore((s) => s.channelId);
  const hasJoinedSFU = useCallStore((s) => s.hasJoinedSFU);
  const callId = useCallStore((s) => s.callId);
  // `acceptCall` rewrites startedAt on a live call, so it cannot identify the
  // session. Without a call id, a join nonce does: it moves only when this
  // user joins the call's SFU again.
  const [joinNonce, setJoinNonce] = useState(0);
  const [previousJoined, setPreviousJoined] = useState(hasJoinedSFU);
  if (previousJoined !== hasJoinedSFU) {
    setPreviousJoined(hasJoinedSFU);
    if (hasJoinedSFU) setJoinNonce((nonce) => nonce + 1);
  }
  const callKey = callId ?? `join-${joinNonce}`;
  // Reset store when call ends
  useEffect(() => {
    if (status !== "active") {
      useCallVoiceStore.getState().reset();
    }
  }, [status]);

  if (status !== "active" || !hasJoinedSFU || !voiceRoomId || !channelId)
    return null;

  return (
    <ActiveCallSession
      key={`${channelId}:${voiceRoomId}:${callKey}`}
      voiceRoomId={voiceRoomId}
      channelId={channelId}
    />
  );
}

/**
 * Inner component — only renders when a call is active.
 * Uses useVoiceChannel with the call's dedicated voice room.
 */
function ActiveCallSession({
  voiceRoomId,
  channelId,
}: {
  voiceRoomId: string;
  channelId: string;
}) {
  const localUserId = useChatStore((s) => s.user?.id);
  const [videoJoin] = useState(getCallVideoJoin);

  const voice = useVoiceChannel({
    channelId,
    roomSlug: voiceRoomId,
    isCall: true,
    autoJoin: true,
    onLeft: () => {
      // SFU disconnected unexpectedly (network error, etc.)
      // Fully reset the call store so the UI cleans up (dashboard hides,
      // call button returns). The user can re-join by clicking "Join call"
      // in the DMCallRegion if the voice channel still has members.
      // A leave can land after the store has moved to another call (the
      // session's props change in place); only end the call it was for.
      const call = useCallStore.getState();
      if (call.voiceRoomId !== voiceRoomId) return;
      call.endCall("disconnected");
    },
  });
  const {
    cameraReady,
    isCameraActive,
    joined,
    roomSlug,
    sfu,
    toggleCamera,
    voiceSessionId,
  } = voice;
  const videoJoinClient = useRef<typeof sfu>(null);
  const videoJoinSessionId = useRef<string | null>(null);
  const startingVideo = useRef(false);

  useEffect(() => {
    // Act only while this intent is still the pending one: once it is spent
    // (camera started, toggle failed) or cancelled by its call, a later
    // dependency change (the user turning the camera off, a new toggle
    // identity) must never start the camera again.
    if (!videoJoin || getCallVideoJoin() !== videoJoin) return;
    if (
      (videoJoinClient.current && sfu !== videoJoinClient.current) ||
      (videoJoinSessionId.current &&
        voiceSessionId !== videoJoinSessionId.current)
    ) {
      videoJoin.cancel();
      return;
    }
    videoJoinClient.current ??= sfu;
    videoJoinSessionId.current ??= voiceSessionId;
    if (
      !joined ||
      !voiceSessionId ||
      roomSlug !== voiceRoomId ||
      !cameraReady
    ) {
      return;
    }
    if (isCameraActive) {
      consumeCallVideoJoin(videoJoin);
      return;
    }
    if (startingVideo.current) return;
    // The intent is spent once the camera toggle has started or failed: one
    // the session ignored (its first capture is still running) keeps it, but
    // a rejection is not retried on later dependency changes.
    startingVideo.current = true;
    void toggleCamera()
      .then(
        (started) => {
          if (started) consumeCallVideoJoin(videoJoin);
        },
        () => {
          consumeCallVideoJoin(videoJoin);
        },
      )
      .finally(() => {
        startingVideo.current = false;
      });
  }, [
    videoJoin,
    cameraReady,
    isCameraActive,
    joined,
    roomSlug,
    sfu,
    toggleCamera,
    voiceSessionId,
    voiceRoomId,
  ]);

  // Sync frequently-changing voice state → useCallVoiceStore
  useEffect(() => {
    useCallVoiceStore.getState().update({
      sfu: voice.sfu,
      joined: voice.joined,
      connectionState: voice.connectionState,
      isCameraActive: voice.isCameraActive,
      isScreenSharing: voice.isScreenSharing,
      isStreamingAudio: voice.isStreamingAudio,
      screenQuality: voice.currentScreenQuality,
      currentScreenSource: voice.currentScreenSource,
      hasCamera: voice.hasCamera,
      hasMicrophone: voice.hasMicrophone,
      audioBlocked: voice.audioBlocked,
      gridItems: voice.gridItems,
      roomSlug: voice.roomSlug,
      voiceSessionId: voice.voiceSessionId,
      streamThumbnails: voice.streamThumbnails,
      watchedStreams: voice.watchedStreams,
      watchersByStreamer: voice.watchersByStreamer,
      focusedId: voice.focusedId,
      isMicOn: voice.isMicOn,
      isDeafened: voice.isDeafened,
      isPreviewHidden: voice.isPreviewHidden,
      spatialAudioState: voice.spatialAudioState,
    });
  }, [
    voice.sfu,
    voice.joined,
    voice.connectionState,
    voice.isCameraActive,
    voice.isScreenSharing,
    voice.isStreamingAudio,
    voice.currentScreenQuality,
    voice.currentScreenSource,
    voice.hasCamera,
    voice.hasMicrophone,
    voice.audioBlocked,
    voice.gridItems,
    voice.roomSlug,
    voice.voiceSessionId,
    voice.streamThumbnails,
    voice.watchedStreams,
    voice.watchersByStreamer,
    voice.focusedId,
    voice.isMicOn,
    voice.isDeafened,
    voice.isPreviewHidden,
    voice.spatialAudioState,
  ]);

  // Sync stable callback refs (these are useCallback-wrapped, rarely change)
  useEffect(() => {
    useCallVoiceStore.getState().update({
      handleLeave: voice.handleLeave,
      toggleMic: voice.toggleMic,
      toggleDeafen: voice.toggleDeafen,
      toggleCamera: voice.toggleCamera,
      toggleScreenShare: voice.toggleScreenShare,
      onToggleStreamAudio: voice.onToggleStreamAudio,
      onToggleWatch: voice.onToggleWatch,
      setFocusedId: voice.setFocusedId,
      togglePreviewHidden: voice.togglePreviewHidden,
      updateSharedSpatialAudioState: voice.updateSharedSpatialAudioState,
    });
  }, [
    voice.handleLeave,
    voice.toggleMic,
    voice.toggleDeafen,
    voice.toggleCamera,
    voice.toggleScreenShare,
    voice.onToggleStreamAudio,
    voice.onToggleWatch,
    voice.setFocusedId,
    voice.togglePreviewHidden,
    voice.updateSharedSpatialAudioState,
  ]);

  // Cleanup store on unmount
  useEffect(() => {
    return () => {
      useCallVoiceStore.getState().reset();
    };
  }, []);

  return (
    <VoiceMediaManager
      sfu={voice.sfu}
      serverId={null}
      channelId={channelId}
      roomSlug={voice.roomSlug}
      voiceSessionId={voice.voiceSessionId}
      localUserId={localUserId}
    />
  );
}
