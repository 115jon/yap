// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { StartCallModal } from "@/components/chat/StartCallModal";
import { VoiceSwitchModal } from "@/components/chat/VoiceSwitchModal";
import {
  START_CALL_CONFIRM_KEY,
  VOICE_SWITCH_CONFIRM_KEY,
} from "@/components/chat/voice-confirmation-preferences";

const cases = [
  {
    name: "StartCallModal",
    key: START_CALL_CONFIRM_KEY,
    title: "Call Ralph?",
    body: "This rings Ralph right away.",
    confirm: "Start call",
    render: (
      onConfirm: () => void,
      onCancel: () => void,
      open = true,
      name = "Ralph",
    ) => (
      <StartCallModal
        open={open}
        targetName={name}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    ),
  },
  {
    name: "VoiceSwitchModal",
    key: VOICE_SWITCH_CONFIRM_KEY,
    title: "Switch to General?",
    body: "You'll leave Standup.",
    confirm: "Switch",
    render: (
      onConfirm: () => void,
      onCancel: () => void,
      open = true,
      name = "General",
    ) => (
      <VoiceSwitchModal
        open={open}
        targetName={name}
        currentType="voice"
        currentName="Standup"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    ),
  },
];

it("falls back to a generic body when the current channel has no name", () => {
  render(
    <VoiceSwitchModal
      open
      targetName="General"
      currentType="call"
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  expect(
    screen.getByText("You'll leave your current call."),
  ).toBeInTheDocument();
});

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe.each(cases)("$name", (c) => {
  it("persists Don't ask again on confirm", () => {
    const onConfirm = vi.fn();
    render(c.render(onConfirm, vi.fn()));

    const dialog = screen.getByRole("dialog", { name: c.title });
    expect(dialog.className).toContain("md:max-w-sm");

    const checkbox = screen.getByRole("checkbox", { name: "Don't ask again" });
    fireEvent.click(checkbox);
    expect((checkbox as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: c.confirm }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(c.key)).toBe("true");
  });

  it("says what happens and focuses the primary button, not the checkbox", () => {
    render(c.render(vi.fn(), vi.fn()));
    expect(screen.getByText(c.body)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: c.confirm })).toHaveFocus();
    expect(
      screen.getByRole("checkbox", { name: "Don't ask again" }),
    ).not.toHaveFocus();
  });

  it("does not persist when the box is left unchecked", () => {
    const onConfirm = vi.fn();
    render(c.render(onConfirm, vi.fn()));
    fireEvent.click(screen.getByRole("button", { name: c.confirm }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(c.key)).toBeNull();
  });

  it("Escape and the stock close button call onCancel", async () => {
    const onCancel = vi.fn();
    const { unmount } = render(c.render(vi.fn(), onCancel));

    fireEvent.keyDown(screen.getByRole("dialog", { name: c.title }), {
      key: "Escape",
    });
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    unmount();

    render(c.render(vi.fn(), onCancel));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(2));
  });

  const tick = () =>
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Don't ask again" });
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  const closings = [
    { way: "Cancel", saves: null, close: () => press("Cancel") },
    { way: "the close button", saves: null, close: () => press("Close") },
    {
      way: "Escape",
      saves: null,
      close: () =>
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    },
    {
      way: "a press outside",
      saves: null,
      close: () =>
        fireEvent.pointerDown(
          document.querySelector('[data-slot="dialog-overlay"]')!,
        ),
    },
    { way: "a confirm", saves: "true", close: () => press(c.confirm) },
  ];

  it.each(closings)(
    "asks again unticked after $way",
    async ({ saves, close }) => {
      const answered = vi.fn();
      const question = (open: boolean) => c.render(answered, answered, open);
      const { rerender } = render(question(true));
      fireEvent.click(tick());
      expect(tick()).toBeChecked();

      // A dialog hears a press outside from its next task on.
      await waitFor(() => {
        close();
        expect(answered).toHaveBeenCalledTimes(1);
      });
      rerender(question(false));
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      expect(localStorage.getItem(c.key)).toBe(saves);
      rerender(question(true));

      expect(tick()).not.toBeChecked();
    },
  );

  it("keeps the tick while it closes by itself, then asks again unticked", () => {
    // On a phone the question is a drawer, which stays while it slides away.
    // jsdom has no getAnimations; without it the drawer is gone at once.
    let phone = true;
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return phone && query.includes("max-width");
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [],
    });
    onTestFinished(() => {
      phone = false;
      vi.unstubAllGlobals();
      Reflect.deleteProperty(Element.prototype, "getAnimations");
    });
    const answered = vi.fn();
    const question = (open: boolean) => c.render(answered, answered, open);
    const { rerender } = render(question(true));
    const closing = tick();
    fireEvent.click(closing);

    rerender(question(false));
    expect(closing).toBeInTheDocument();
    expect(closing).toBeChecked();
    rerender(question(true));

    expect(tick()).not.toBeChecked();
    press(c.confirm);
    expect(localStorage.getItem(c.key)).toBeNull();
  });

  it("is unticked when another question takes its place", () => {
    const { rerender } = render(c.render(vi.fn(), vi.fn()));
    fireEvent.click(tick());

    rerender(c.render(vi.fn(), vi.fn(), true, "Someone else"));

    expect(screen.getByRole("dialog")).toHaveAccessibleName(/Someone else/);
    expect(tick()).not.toBeChecked();
  });
});
