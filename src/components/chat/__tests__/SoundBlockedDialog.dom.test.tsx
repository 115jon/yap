// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { useCallStore } from "@/stores/useCallStore";
import { SoundBlockedDialog } from "../SoundBlockedDialog";

let tell: ((needed: boolean) => void) | null = null;
vi.mock("@/lib/sounds", () => ({
  onSoundInteractionNeeded: (cb: typeof tell) => {
    tell = cb;
  },
  dismissSoundInteraction: vi.fn(),
  resumeSoundContext: vi.fn(),
}));
vi.mock("@/lib/voice/prewarm-audio-context", () => ({
  prewarmAudioContext: vi.fn(),
}));

const dialog = () => screen.queryByRole("dialog", { name: "Turn on sound" });
const call = (status: "idle" | "ringing_incoming" | "active") =>
  act(() => useCallStore.setState({ status }));
const blocked = (needed: boolean) => act(() => tell?.(needed));

describe("SoundBlockedDialog", () => {
  // Loaded on first use, which can take longer than a find waits.
  beforeAll(async () => {
    await import("@/components/voice/AudioInteractionModal");
  }, 30_000);
  beforeEach(() => {
    useCallStore.setState({ status: "idle" });
    render(<SoundBlockedDialog />);
  });
  afterEach(cleanup);

  it("asks for a click while the sound is blocked", async () => {
    blocked(true);
    expect(
      await screen.findByRole("dialog", { name: "Turn on sound" }),
    ).toBeVisible();
    blocked(false);
    expect(dialog()).toBeNull();
  });

  it("waits until a call stops ringing", async () => {
    call("ringing_incoming");
    blocked(true);
    await act(() => import("@/components/voice/AudioInteractionModal"));
    expect(dialog()).toBeNull();
    call("idle");
    expect(
      await screen.findByRole("dialog", { name: "Turn on sound" }),
    ).toBeVisible();
  });

  it("makes way for a call that starts while it is open", async () => {
    blocked(true);
    await screen.findByRole("dialog", { name: "Turn on sound" });
    call("ringing_incoming");
    expect(dialog()).toBeNull();
  });
});
