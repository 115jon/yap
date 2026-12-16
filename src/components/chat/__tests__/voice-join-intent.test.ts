import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prefetch: vi.fn(),
  prewarm: vi.fn(),
  loadView: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@/lib/voice/voice-admission-client", () => ({
  prefetchVoiceChannelJoin: mocks.prefetch,
}));
vi.mock("@/lib/voice/webrtc-prewarm", () => ({
  prewarmWebRtc: mocks.prewarm,
}));
vi.mock("../voice-channel-view-chunk", () => ({
  loadVoiceChannelView: mocks.loadView,
}));

import {
  clearStandbyRegistryForTests,
  setStandbyWarm,
} from "@/lib/voice/standby-registry";
import {
  getStandbyIntent,
  resetStandbyGateForTests,
} from "@/lib/voice/standby-gate";
import { startVoiceJoinIntent } from "../voice-join-intent";

const target = { serverId: "server", channelId: "voice-1" };
const intent = { userId: "user-1", ...target };

beforeEach(() => {
  clearStandbyRegistryForTests();
  resetStandbyGateForTests();
  vi.clearAllMocks();
});

it("starts the voice stage's download and the join's tickets on intent", () => {
  startVoiceJoinIntent(intent);

  expect(mocks.loadView).toHaveBeenCalledOnce();
  expect(mocks.prewarm).toHaveBeenCalledOnce();
  expect(mocks.prefetch).toHaveBeenCalledWith(target);
});

it("fetches no tickets for a channel whose standby is warm", () => {
  setStandbyWarm("voice-1", "server", true);

  startVoiceJoinIntent(intent);

  expect(mocks.loadView).toHaveBeenCalledOnce();
  expect(mocks.prefetch).not.toHaveBeenCalled();
  expect(mocks.prewarm).not.toHaveBeenCalled();
});

it("names the pointed-at channel and account for the warm session", () => {
  startVoiceJoinIntent(intent);

  expect(getStandbyIntent()).toEqual(intent);
});
