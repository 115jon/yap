import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  promote: vi.fn(() => true),
  settings: { isMuted: false, isDeafened: false },
}));

vi.mock("@/lib/voice/standby-registry", () => ({
  promoteWarmStandbyOnActivation: mocks.promote,
}));
vi.mock("@/stores/useVoiceSettingsStore", () => ({
  useVoiceSettingsStore: {
    getState: () => ({ getSettings: () => mocks.settings }),
  },
}));

import { promoteVoiceRowOnActivation } from "../voice-row-activation";

const voice = { id: "voice-1", server_id: "server", channel_type: "voice" };
const base = {
  channel: voice,
  userId: "user-1",
  callActive: false,
  activeChannelId: "text-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.settings = { isMuted: false, isDeafened: false };
});

describe("promoteVoiceRowOnActivation", () => {
  it("promotes a voice row that will auto-join, carrying mute and deafen", () => {
    mocks.settings = { isMuted: true, isDeafened: true };

    expect(promoteVoiceRowOnActivation(base)).toBe(true);

    expect(mocks.promote).toHaveBeenCalledWith({
      channelId: "voice-1",
      serverId: "server",
      userId: "user-1",
      selfMute: true,
      selfDeaf: true,
    });
  });

  it("takes today's path when the join would not start", () => {
    // A text channel, a call in the way, no account, nothing selected.
    expect(
      promoteVoiceRowOnActivation({
        ...base,
        channel: { ...voice, channel_type: "text" },
      }),
    ).toBe(false);
    expect(promoteVoiceRowOnActivation({ ...base, callActive: true })).toBe(
      false,
    );
    expect(promoteVoiceRowOnActivation({ ...base, userId: undefined })).toBe(
      false,
    );
    expect(promoteVoiceRowOnActivation({ ...base, channel: undefined })).toBe(
      false,
    );
    expect(
      promoteVoiceRowOnActivation({
        ...base,
        channel: { id: "voice-1", channel_type: "voice" },
      }),
    ).toBe(false);
    // The stage that is already open joins only when asked to.
    expect(
      promoteVoiceRowOnActivation({ ...base, activeChannelId: "voice-1" }),
    ).toBe(false);
    expect(mocks.promote).not.toHaveBeenCalled();
  });

  it("promotes the open stage when the activation asks to join it", () => {
    expect(
      promoteVoiceRowOnActivation({
        ...base,
        activeChannelId: "voice-1",
        forceVoiceJoin: true,
      }),
    ).toBe(true);
  });

  it("reports a channel with no warm standby as not promoted", () => {
    mocks.promote.mockReturnValueOnce(false);

    expect(promoteVoiceRowOnActivation(base)).toBe(false);
  });
});
