// @vitest-environment jsdom

// On a phone a dialog is a drawer that slides away for a moment after it
// closes. What it says must not change while it does.

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}));
vi.mock("@/lib/api-client", () => ({
  ...api,
  apiPut: vi.fn(),
  apiPatch: vi.fn(),
  apiUpload: vi.fn(),
}));

import { ActionSheet } from "@/components/ui/action-sheet";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { initialState } from "@/lib/chat-reducer";
import { getNewYorkDateKey } from "@/lib/wordle";
import { useChatStore } from "@/stores/chat-store";

import { BanMemberDialog, type BanTarget } from "../BanMemberDialog";
import ChannelSidebar from "../ChannelSidebar";
import FriendsView from "../FriendsView";
import SoundboardPicker from "../SoundboardPicker";
import { WordleActivityStage } from "../WordleActivityStage";

function setViewport(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
}

const drawer = (name: string) => screen.findByRole("dialog", { name });

/** The drawer has been told to close and is still on the page. */
function expectClosing(element: HTMLElement) {
  expect(element).toBeInTheDocument();
  expect(element).toHaveAttribute("data-closed");
}

describe("a drawer that is sliding away", () => {
  const desktop = window.innerWidth;

  beforeEach(() => {
    setViewport(390);
    // jsdom has no getAnimations; without it the drawer is gone at once.
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [],
    });
    useChatStore.setState(initialState);
    api.apiGet.mockReset().mockReturnValue(new Promise(() => {}));
    api.apiDelete.mockReset().mockResolvedValue({});
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(Element.prototype, "getAnimations");
    setViewport(desktop);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("keeps the typed ban reason, then asks again with an empty one", async () => {
    const onBan = vi.fn();
    const ada = { serverId: "s-1", userId: "u-ada", username: "ada" };
    const grace = { serverId: "s-1", userId: "u-grace", username: "grace" };
    const question = (target: BanTarget | null) => (
      <BanMemberDialog target={target} onClose={() => {}} onBan={onBan} />
    );
    const { rerender } = render(question(ada));
    const dialog = await drawer("Ban member");
    const reason = within(dialog).getByLabelText(/Reason/);
    fireEvent.change(reason, { target: { value: "spam" } });

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    rerender(question(null));
    expectClosing(dialog);
    expect(reason).toHaveValue("spam");
    fireEvent.click(within(dialog).getByRole("button", { name: "Ban ada" }));
    expect(onBan).not.toHaveBeenCalled();

    rerender(question(ada));
    expect(screen.getByLabelText(/Reason/)).toHaveValue("");
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: "spam" },
    });

    // Another person in its place, without a close in between.
    rerender(question(grace));
    expect(screen.getByText("Ban grace")).toBeInTheDocument();
    expect(screen.getByLabelText(/Reason/)).toHaveValue("");
  });

  it("still asks about the category, and its button deletes nothing", async () => {
    render(
      <TooltipProvider>
        <ChannelSidebar
          channels={[
            {
              id: "c-1",
              server_id: "s-1",
              name: "general",
              channel_type: "text",
              category_id: "cat-1",
              position: 0,
              created_at: "2026-01-01T00:00:00Z",
            },
          ]}
          categories={[
            {
              id: "cat-1",
              server_id: "s-1",
              name: "Projects",
              rank: 0,
            },
          ]}
          activeChannelId={null}
          serverId="s-1"
          serverName="Yap HQ"
          canManageChannels
          onSelect={() => {}}
        />
      </TooltipProvider>,
    );
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Collapse Projects" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete category" }),
    );
    const dialog = await drawer("Delete category");

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expectClosing(dialog);
    expect(dialog).toHaveAccessibleName("Delete category");
    expect(dialog).toHaveTextContent(/Projects will be deleted/);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete category" }),
    );
    await act(async () => {});
    expect(api.apiDelete).not.toHaveBeenCalled();
  });

  it("still names the friend, and its button removes nobody", async () => {
    useChatStore.setState({
      relationships: [
        {
          user: {
            id: "u-ada",
            username: "ada",
            display_name: "Ada Lovelace",
            status: "online",
          },
          type: 0,
          created_at: "",
        },
      ],
      onlineUsers: new Set(["u-ada"]),
    } as never);
    render(
      <TooltipProvider>
        <FriendsView onMenuClick={() => {}} onSelectDm={() => {}} />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove friend" }));
    const dialog = await drawer("Remove friend");

    fireEvent.click(within(dialog).getByRole("button", { name: "Keep" }));
    expectClosing(dialog);
    expect(dialog).toHaveAccessibleName("Remove friend");
    expect(dialog).toHaveTextContent(/Ada Lovelace will be removed/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await act(async () => {});
    expect(api.apiDelete).not.toHaveBeenCalled();
  });

  it("keeps the sound's name and its actions", async () => {
    api.apiGet.mockImplementation((url: string) =>
      url.includes("/soundboard")
        ? Promise.resolve([
            {
              id: "clip-1",
              name: "Server clip",
              file_url: "/api/attachments/clip-1",
              volume: 1,
              server_id: "s-1",
            },
          ])
        : Promise.resolve({ favorites: [] }),
    );
    render(
      <SoundboardPicker
        onClose={vi.fn()}
        sfu={null}
        serverId="s-1"
        channelId="c-1"
        localUserId="u-me"
      />,
    );
    const play = await screen.findByRole("button", {
      name: "Play Server clip",
    });
    vi.useFakeTimers();
    fireEvent.pointerDown(play, {
      pointerType: "touch",
      isPrimary: true,
      pointerId: 1,
      clientX: 20,
      clientY: 20,
    });
    act(() => vi.advanceTimersByTime(450));
    vi.useRealTimers();
    const sheet = await drawer("Server clip");
    const edit = within(sheet).getByRole("button", { name: "Edit sound" });

    fireEvent.keyDown(sheet, { key: "Escape" });
    expectClosing(sheet);
    expect(sheet).toHaveAccessibleName("Server clip");
    expect(edit).toBeInTheDocument();
  });

  it("keeps asking whether to give up the round, then starts over", async () => {
    localStorage.setItem("voice-wordle:how-to-play-seen", "true");
    localStorage.setItem("voice-wordle:hint-notice-seen", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            id: 1,
            print_date: getNewYorkDateKey(new Date()),
            solution: "crane",
            editor: "Test editor",
            source: "nyt",
          }),
        ),
      ),
    );
    const sendAppEvent = vi.fn();
    const sfu = {
      on: vi.fn(() => () => undefined),
      voiceGW: { sendAppEvent },
    } as unknown as ComponentProps<typeof WordleActivityStage>["sfu"];
    render(
      <WordleActivityStage
        sfu={sfu}
        channelId="channel-1"
        localUserId="user-1"
        participants={[{ userId: "user-1", name: "Ada" }]}
      />,
    );
    const open = await screen.findByRole("button", { name: "Open hints" });
    fireEvent.click(open);
    const hints = await drawer("Hints");
    fireEvent.click(
      within(hints).getByRole("button", { name: /reveal the answer/ }),
    );

    fireEvent.keyDown(hints, { key: "Escape" });
    expectClosing(hints);
    expect(hints).toHaveTextContent("Give up this round?");
    fireEvent.click(
      within(hints).getByRole("button", { name: "Reveal answer" }),
    );
    expect(sendAppEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({
        progress: expect.objectContaining({ missed: true }),
      }),
    );

    fireEvent.click(open);
    expect(await drawer("Hints")).not.toHaveTextContent("Give up this round?");
  });

  it("keeps why a confirm failed, and its button does nothing more", async () => {
    const onConfirm = vi.fn(() => Promise.reject(new Error("boom")));
    function Question() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Ask
          </button>
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            title="Delete channel"
            description="#general will be deleted."
            confirmLabel="Delete channel"
            errorAction="delete this channel"
            onConfirm={onConfirm}
          />
        </>
      );
    }
    render(<Question />);
    const dialog = await drawer("Delete channel");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete channel" }),
    );
    const why = await within(dialog).findByRole("alert");

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expectClosing(dialog);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete channel" }),
    );
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(why).toBeInTheDocument();

    fireEvent.click(screen.getByText("Ask"));
    await waitFor(() => expect(why).not.toBeInTheDocument());
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Delete channel");
  });

  it("runs an action once, however often its row is tapped", async () => {
    const run = vi.fn();
    function Menu() {
      const [open, setOpen] = useState(true);
      return (
        <ActionSheet
          open={open}
          onOpenChange={setOpen}
          items={[{ label: "Add to favorites", onClick: run }]}
        />
      );
    }
    render(<Menu />);
    const row = await screen.findByRole("button", { name: "Add to favorites" });
    fireEvent.click(row);
    expect(row).toBeInTheDocument();
    fireEvent.click(row);

    expect(run).toHaveBeenCalledTimes(1);
  });
});
