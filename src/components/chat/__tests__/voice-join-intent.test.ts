import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prefetch: vi.fn(),
  prewarm: vi.fn(),
  loadView: vi.fn(() => Promise.resolve({})),
  loadHost: vi.fn(() => Promise.resolve({})),
  gateOpen: vi.fn(() => false),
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
vi.mock("../voice-standby-host-chunk", () => ({
  loadVoiceStandbyHost: mocks.loadHost,
}));
vi.mock("@/lib/voice/standby-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/voice/standby-gate")>()),
  isStandbyGateOpen: mocks.gateOpen,
}));

import {
  clearStandbyRegistryForTests,
  setStandbyWarm,
} from "@/lib/voice/standby-registry";
import {
  getStandbyIntent,
  resetStandbyGateForTests,
} from "@/lib/voice/standby-gate";
import { ChunkLoadError } from "@/lib/load-chunk";
import { startVoiceJoinIntent } from "../voice-join-intent";

const target = { serverId: "server", channelId: "voice-1" };
const intent = { userId: "user-1", ...target };

beforeEach(() => {
  clearStandbyRegistryForTests();
  resetStandbyGateForTests();
  vi.clearAllMocks();
  mocks.gateOpen.mockReturnValue(false);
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

it("fetches the standby host alongside its render once the gate is open", () => {
  mocks.gateOpen.mockReturnValue(true);

  startVoiceJoinIntent(intent);

  expect(mocks.loadHost).toHaveBeenCalledOnce();
});

it("fetches no standby host while the gate is closed", () => {
  startVoiceJoinIntent(intent);

  expect(mocks.loadHost).not.toHaveBeenCalled();
});

it("ignores a standby host that is gone after a deploy", async () => {
  mocks.gateOpen.mockReturnValue(true);
  mocks.loadHost.mockRejectedValueOnce(new ChunkLoadError());
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);

  startVoiceJoinIntent(intent);
  await new Promise((resolve) => setTimeout(resolve, 0));
  process.off("unhandledRejection", unhandled);

  expect(unhandled).not.toHaveBeenCalled();
});
