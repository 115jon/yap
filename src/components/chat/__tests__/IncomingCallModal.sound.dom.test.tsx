// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useChatStore } from "@/stores/chat-store";
import { useCallStore } from "@/stores/useCallStore";
import { IncomingCallModal } from "../IncomingCallModal";
import { SoundBlockedDialog } from "../SoundBlockedDialog";

const sound = vi.hoisted(() => ({
  tell: null as ((needed: boolean) => void) | null,
  steps: [] as string[],
}));
vi.mock("@/lib/sounds", () => ({
  onSoundInteractionNeeded: (cb: typeof sound.tell) => {
    sound.tell = cb;
  },
  dismissSoundInteraction: () => sound.tell?.(false),
  playRingStop: () => sound.steps.push("ring stops"),
  resumeSoundContext: () => sound.steps.push("sound on"),
}));
vi.mock("@/lib/voice/prewarm-audio-context", () => ({
  disposePrewarmedAudioContext: vi.fn(),
  prewarmAudioContext: vi.fn(),
}));

const sendCallDecline = vi.fn();
const before = useChatStore.getState();
const ring = (callId: string) =>
  act(() =>
    useCallStore.setState({
      status: "ringing_incoming",
      callId,
      channelId: "dm-1",
      remoteUser: { id: "u-1", username: "caller", display_name: "Caller" },
    }),
  );
const hangUp = () =>
  act(() =>
    useCallStore.setState({ status: "idle", callId: null, remoteUser: null }),
  );
const soundDialog = () =>
  screen.queryByRole("dialog", { name: "Turn on sound" });
const accept = () => screen.getByRole("button", { name: "Accept" });

describe("a call and the blocked sound", () => {
  beforeAll(async () => {
    await import("@/components/voice/AudioInteractionModal");
  }, 30_000);
  beforeEach(() => {
    sendCallDecline.mockClear();
    sound.steps.length = 0;
    useChatStore.setState({
      activeChannelId: "elsewhere",
      gateway: { ...before.gateway, sendCallDecline },
    });
    render(
      <>
        <textarea aria-label="Message" />
        <SoundBlockedDialog />
        <IncomingCallModal />
      </>,
    );
    screen.getByLabelText("Message").focus();
  });
  afterEach(() => {
    cleanup();
    hangUp();
    useChatStore.setState(before, true);
  });

  async function ringOverTheSoundDialog(callId: string) {
    act(() => sound.tell?.(true));
    await waitFor(() => expect(soundDialog()).toBeVisible());
    ring(callId);
    await waitFor(() => expect(soundDialog()).toBeNull());
    // The closed dialog hands the focus back a moment later.
    await act(() => new Promise((done) => setTimeout(done, 300)));
  }

  it("keeps ringing, with the text box focused, when it closes the sound dialog", async () => {
    await ringOverTheSoundDialog("call-1");
    expect(sendCallDecline).not.toHaveBeenCalled();
    expect(accept()).toBeVisible();
    expect(screen.getByLabelText("Message")).toHaveFocus();
  });

  it("does the same for a second call", async () => {
    ring("call-1");
    hangUp();
    screen.getByLabelText("Message").focus();
    await ringOverTheSoundDialog("call-2");
    expect(sendCallDecline).not.toHaveBeenCalled();
    expect(accept()).toBeVisible();
    expect(screen.getByLabelText("Message")).toHaveFocus();
  });

  it("takes no key from someone typing as the first call arrives", async () => {
    const user = userEvent.setup();
    const send = vi.fn((e: KeyboardEvent) => e.key === "Enter");
    const box = screen.getByLabelText<HTMLTextAreaElement>("Message");
    box.addEventListener("keydown", send);
    await user.keyboard("hello ");
    ring("call-1");
    act(() => sound.tell?.(true));
    await act(() => new Promise((done) => setTimeout(done, 300)));
    await user.keyboard("there you{Enter}");
    expect(box.value).toBe("hello there you\n");
    expect(send).toHaveLastReturnedWith(true);
    expect(soundDialog()).toBeNull();
    expect(accept()).toBeVisible();
    expect(sendCallDecline).not.toHaveBeenCalled();
  });

  it("does not open over a menu while a call rings", async () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Commands</DialogTitle>
          <input aria-label="Search commands" />
        </DialogContent>
      </Dialog>,
    );
    const search = screen.getByLabelText("Search commands");
    act(() => search.focus());
    ring("call-1");
    act(() => sound.tell?.(true));
    await act(() => new Promise((done) => setTimeout(done, 300)));
    expect(soundDialog()).toBeNull();
    expect(screen.getByRole("dialog", { name: "Commands" })).toBeVisible();
    expect(search).toHaveFocus();
  });

  it("stops the ring before a decline turns the sound on", () => {
    ring("call-1");
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(sound.steps).toEqual(["ring stops", "sound on"]);
    expect(sendCallDecline).toHaveBeenCalledWith("call-1");
  });
});
