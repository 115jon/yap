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
import { startVoiceJoinIntent } from "../voice-join-intent";

const target = { serverId: "server", channelId: "voice-1" };

beforeEach(() => {
  clearStandbyRegistryForTests();
  vi.clearAllMocks();
});

it("starts the voice stage's download and the join's tickets on intent", () => {
  startVoiceJoinIntent(target);

  expect(mocks.loadView).toHaveBeenCalledOnce();
  expect(mocks.prewarm).toHaveBeenCalledOnce();
  expect(mocks.prefetch).toHaveBeenCalledWith(target);
});

it("fetches no tickets for a channel whose standby is warm", () => {
  setStandbyWarm("voice-1", "server", true);

  startVoiceJoinIntent(target);

  expect(mocks.loadView).toHaveBeenCalledOnce();
  expect(mocks.prefetch).not.toHaveBeenCalled();
  expect(mocks.prewarm).not.toHaveBeenCalled();
});
