// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ apiPatch: vi.fn() }));
vi.mock("@/lib/api-client", () => api);

import { useSoundSettingsStore } from "@/stores/useSoundSettingsStore";
import {
  applyVoiceJoinNotifyUpdate,
  reconcileVoiceJoinNotify,
  setVoiceJoinNotify,
} from "../voice-join-setting-sync";

const USER = "user-1";
const MARK = `voice-join-notify-synced:${USER}`;

const local = () =>
  useSoundSettingsStore.getState().getSettings(USER).voiceChannelJoins;
const setLocal = (value: boolean) =>
  useSoundSettingsStore
    .getState()
    .updateSettings({ voiceChannelJoins: value }, USER);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  localStorage.clear();
  useSoundSettingsStore.setState({
    currentUser: USER,
    userSettings: {},
    _cache: {},
  });
  api.apiPatch.mockReset();
  api.apiPatch.mockResolvedValue({});
});

describe("reconcileVoiceJoinNotify", () => {
  it("does nothing for a server that predates the setting", () => {
    setLocal(false);
    reconcileVoiceJoinNotify(USER, undefined);
    expect(local()).toBe(false);
    expect(api.apiPatch).not.toHaveBeenCalled();
    expect(localStorage.getItem(MARK)).toBeNull();
  });

  it("pushes a local off to the account once, and records it", async () => {
    setLocal(false);
    reconcileVoiceJoinNotify(USER, true);
    await flush();
    expect(api.apiPatch).toHaveBeenCalledTimes(1);
    expect(api.apiPatch).toHaveBeenCalledWith("/api/update-profile", {
      voiceJoinNotify: false,
    });
    expect(local()).toBe(false);
    expect(localStorage.getItem(MARK)).toBe("1");

    // The account is now off; a later load only reads it back.
    reconcileVoiceJoinNotify(USER, false);
    expect(api.apiPatch).toHaveBeenCalledTimes(1);
    expect(local()).toBe(false);
  });

  it("never repeats the push: an account turned on elsewhere wins afterwards", async () => {
    setLocal(false);
    reconcileVoiceJoinNotify(USER, true);
    await flush();
    api.apiPatch.mockClear();

    reconcileVoiceJoinNotify(USER, true);
    expect(api.apiPatch).not.toHaveBeenCalled();
    expect(local()).toBe(true);
  });

  it("tries again at the next load when the push fails", async () => {
    api.apiPatch.mockRejectedValueOnce(new Error("offline"));
    setLocal(false);
    reconcileVoiceJoinNotify(USER, true);
    await flush();
    expect(localStorage.getItem(MARK)).toBeNull();
    expect(local()).toBe(false);

    reconcileVoiceJoinNotify(USER, true);
    await flush();
    expect(api.apiPatch).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(MARK)).toBe("1");
  });

  it("takes the account's value when the device never turned it off", () => {
    reconcileVoiceJoinNotify(USER, true);
    expect(local()).toBe(true);
    expect(api.apiPatch).not.toHaveBeenCalled();
    expect(localStorage.getItem(MARK)).toBe("1");
  });

  it("takes an account off over a local on, without a push", () => {
    setLocal(true);
    reconcileVoiceJoinNotify(USER, false);
    expect(local()).toBe(false);
    expect(api.apiPatch).not.toHaveBeenCalled();
  });
});

describe("applyVoiceJoinNotifyUpdate", () => {
  it("copies a boolean from another session and ignores anything else", () => {
    applyVoiceJoinNotifyUpdate(USER, false);
    expect(local()).toBe(false);
    applyVoiceJoinNotifyUpdate(USER, "yes");
    applyVoiceJoinNotifyUpdate(USER, undefined);
    expect(local()).toBe(false);
    applyVoiceJoinNotifyUpdate(USER, true);
    expect(local()).toBe(true);
    expect(api.apiPatch).not.toHaveBeenCalled();
  });
});

describe("setVoiceJoinNotify", () => {
  it("flips the local copy and saves it to the account", async () => {
    await setVoiceJoinNotify(USER, false);
    expect(local()).toBe(false);
    expect(api.apiPatch).toHaveBeenCalledWith("/api/update-profile", {
      voiceJoinNotify: false,
    });
  });

  it("puts the switch back and rethrows when the save fails", async () => {
    api.apiPatch.mockRejectedValueOnce(new Error("nope"));
    await expect(setVoiceJoinNotify(USER, false)).rejects.toThrow("nope");
    expect(local()).toBe(true);
  });

  it("settles the one-time migration, so a later load cannot undo the choice", async () => {
    setLocal(false);
    await setVoiceJoinNotify(USER, true);
    api.apiPatch.mockClear();
    reconcileVoiceJoinNotify(USER, true);
    expect(api.apiPatch).not.toHaveBeenCalled();
    expect(local()).toBe(true);
  });
});
