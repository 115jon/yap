import { clog } from "@/lib/console-logger";

const mediaLog = clog("MediaDevices");
// ============================================================================
// useMediaDevices — device enumeration + live audio constraint updates
//
// Uses a module-level Zustand store so ALL consumers share the same device
// state. The useEffect in useMediaDevices() runs exactly once per mount,
// but since it writes to a global store, all readers (UserPanel, VoiceChannel,
// Settings, etc.) see the same hasMicrophone / hasCamera values.
// ============================================================================

import { useEffect } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/shallow";
import {
  getMediaDeviceSnapshot,
  type MediaDeviceInfo_Custom,
} from "@/lib/media-device-snapshot";

interface MediaDeviceState {
  hasMicrophone: boolean;
  hasCamera: boolean;
  audioInputs: MediaDeviceInfo_Custom[];
  audioOutputs: MediaDeviceInfo_Custom[];
  videoInputs: MediaDeviceInfo_Custom[];
}

// ── Global store — single source of truth for device availability ────────
export const useMediaDeviceStore = create<
  MediaDeviceState & { _update: (partial: Partial<MediaDeviceState>) => void }
>()((set) => ({
  hasMicrophone: false,
  hasCamera: false,
  audioInputs: [],
  audioOutputs: [],
  videoInputs: [],
  _update: (partial) => set(partial),
}));

/** A prior grant can unlock controls before enumeration finishes. */
function checkGrantedDevices(isCurrent: () => boolean): void {
  if (!navigator.mediaDevices || !navigator.permissions?.query) return;
  const granted = (name: PermissionName) =>
    navigator.permissions.query({ name }).then(
      (permission) => permission.state === "granted",
      () => false,
    );
  void Promise.all([
    granted("microphone" as PermissionName),
    granted("camera" as PermissionName),
  ]).then(([hasMicrophone, hasCamera]) => {
    if (!isCurrent() || (!hasMicrophone && !hasCamera)) return;
    useMediaDeviceStore.getState()._update({
      ...(hasMicrophone && { hasMicrophone }),
      ...(hasCamera && { hasCamera }),
    });
  });
}

/** Availability for visible controls that do not need device names. */
export function useDeviceAvailability(enabled = true) {
  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (!enabled || !devices?.enumerateDevices) return;
    let active = true;
    let enumerated = false;
    const enumerate = async () => {
      try {
        const available = await devices.enumerateDevices();
        if (!active) return;
        enumerated = true;
        useMediaDeviceStore.getState()._update({
          hasMicrophone: available.some(
            (device) => device.kind === "audioinput",
          ),
          hasCamera: available.some((device) => device.kind === "videoinput"),
        });
      } catch {
        // A picker or a voice session can retry when it opens.
      }
    };
    checkGrantedDevices(() => active && !enumerated);
    void enumerate();
    devices.addEventListener?.("devicechange", enumerate);
    return () => {
      active = false;
      devices.removeEventListener?.("devicechange", enumerate);
    };
  }, [enabled]);

  return useMediaDeviceStore(
    useShallow((s) => ({
      hasMicrophone: s.hasMicrophone,
      hasCamera: s.hasCamera,
    })),
  );
}

// ── Module-level dedup: only the first mount triggers full enumeration ───
let _mountCount = 0;
let _cleanup: (() => void) | null = null;

export function useMediaDevices(): MediaDeviceState {
  const store = useMediaDeviceStore();

  useEffect(() => {
    _mountCount++;
    const release = () => {
      _mountCount--;
      if (_mountCount === 0 && _cleanup) {
        _cleanup();
        _cleanup = null;
      }
    };
    if (_mountCount > 1) return release;

    const update = useMediaDeviceStore.getState()._update;
    let active = true;
    let enumerated = false;
    checkGrantedDevices(() => active && !enumerated);

    const enumerate = async () => {
      try {
        if (
          typeof navigator === "undefined" ||
          !navigator.mediaDevices ||
          !navigator.mediaDevices.enumerateDevices
        ) {
          mediaLog.warn(
            "navigator.mediaDevices.enumerateDevices is not supported in this environment",
          );
          update({ hasMicrophone: false, hasCamera: false });
          return;
        }

        mediaLog.debug("Requesting device list...");
        const snapshot = await getMediaDeviceSnapshot();
        if (!active) return;
        enumerated = true;
        mediaLog.debug(
          "Raw devices:",
          JSON.stringify(
            snapshot.rawDevices.map((d) => ({
              kind: d.kind,
              deviceId: d.deviceId?.substring(0, 12) + "...",
              groupId: d.groupId?.substring(0, 8) + "...",
              label: d.label || "(empty)",
            })),
          ),
        );

        mediaLog.debug("Found counts:", {
          mics: snapshot.audioInputs.length,
          cams: snapshot.videoInputs.length,
          speakers: snapshot.audioOutputs.length,
        });

        update({
          hasMicrophone: snapshot.audioInputs.length > 0,
          hasCamera: snapshot.videoInputs.length > 0,
          audioInputs: snapshot.audioInputs,
          audioOutputs: snapshot.audioOutputs,
          videoInputs: snapshot.videoInputs,
        });
      } catch (err) {
        mediaLog.error("Enumeration failed:", err);
        // On error, we default to false to be safe (disable controls)
        if (active) update({ hasMicrophone: false, hasCamera: false });
      }
    };

    enumerate();

    // Listen for physical device changes (plug/unplug)
    navigator.mediaDevices?.addEventListener?.("devicechange", enumerate);

    // Listen for permission grants — when the user grants camera/mic
    // permission through the normal join flow, re-enumerate to get
    // full device labels and all devices
    const permissionCleanups: (() => void)[] = [];
    const watchPermission = async (name: string) => {
      try {
        const status = await navigator.permissions.query({
          name: name as PermissionName,
        });
        const onChange = () => {
          if (status.state === "granted") {
            enumerate();
          }
        };
        if (!active) return;
        status.addEventListener("change", onChange);
        permissionCleanups.push(() =>
          status.removeEventListener("change", onChange),
        );
      } catch {
        // permissions.query not supported for this name — skip
      }
    };
    watchPermission("camera");
    watchPermission("microphone");

    _cleanup = () => {
      active = false;
      navigator.mediaDevices?.removeEventListener?.("devicechange", enumerate);
      permissionCleanups.forEach((fn) => fn());
    };

    return release;
  }, []);

  return {
    hasMicrophone: store.hasMicrophone,
    hasCamera: store.hasCamera,
    audioInputs: store.audioInputs,
    audioOutputs: store.audioOutputs,
    videoInputs: store.videoInputs,
  };
}
