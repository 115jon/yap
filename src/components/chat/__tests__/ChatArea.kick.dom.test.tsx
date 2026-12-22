// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiDelete, apiPost } = vi.hoisted(() => ({
  apiDelete: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiGet: vi.fn(() => new Promise(() => {})),
  apiPost,
  apiPut: vi.fn(() => new Promise(() => {})),
  apiPatch: vi.fn(() => new Promise(() => {})),
  apiDelete,
}));

// Each surface with a menu, reduced to the Kick it was handed. The member list
// also shows its Ban.
type Surface = {
  onKick?: (userId: string, username: string) => void;
  onBan?: (userId: string, username: string) => void;
  onThread?: (messageId: string) => void;
};
const { kickButton } = vi.hoisted(() => ({
  kickButton: (name: string, onKick: Surface["onKick"]) =>
    onKick ? (
      <button type="button" onClick={() => onKick("u-lower", "lower")}>
        Kick from {name}
      </button>
    ) : null,
}));
vi.mock("../VirtualMessageList", () => ({
  default: ({ onKick, onThread }: Surface) => (
    <>
      {kickButton("messages", onKick)}
      <button type="button" onClick={() => onThread?.("m-1")}>
        Open thread
      </button>
    </>
  ),
}));
vi.mock("../ThreadSidebar", () => ({
  default: ({ onKick }: Surface) => kickButton("thread", onKick),
}));
vi.mock("../MemberList", () => ({
  default: ({ onKick, onBan }: Surface) => (
    <>
      {kickButton("members", onKick)}
      <button type="button" onClick={() => onBan?.("u-lower", "lower")}>
        Ban from members
      </button>
    </>
  ),
}));
vi.mock("../MessageInput", () => ({
  default: () => null,
  ComposerReadOnly: () => null,
}));
vi.mock("../ChatHeader", () => ({ ChatHeader: () => null }));

import { useChatStore } from "@/stores/chat-store";
import ChatArea from "../ChatArea";
import { modRoles, seedServer } from "./member-removal-fixture";

const initialState = useChatStore.getState();

beforeEach(() => {
  apiDelete.mockReset();
  apiPost.mockReset().mockReturnValue(new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  useChatStore.setState(initialState, true);
});

// The member panel opens as a sheet here, which hides the chat behind it.
function mountChat(surface: Surfaces, myRoles = modRoles) {
  seedServer(myRoles);
  render(
    <ChatArea
      channelId="c-1"
      channelName="general"
      serverId="s-1"
      showMembers={surface === "members"}
      onMenuClick={vi.fn()}
    />,
  );
}

const surfaces = ["members", "messages", "thread"] as const;
type Surfaces = (typeof surfaces)[number];

async function chooseKick(surface: Surfaces) {
  if (surface === "thread") {
    fireEvent.click(screen.getByRole("button", { name: "Open thread" }));
  }
  fireEvent.click(
    await screen.findByRole("button", { name: `Kick from ${surface}` }),
  );
  return screen.findByRole("dialog", { name: "Kick member" });
}

const confirmIn = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Kick" });
const dialogGone = () =>
  expect(screen.queryByRole("dialog", { name: "Kick member" })).toBeNull();

describe("chat: Kick from a menu", () => {
  it.each(surfaces)(
    "from the %s: confirms, then sends one request",
    async (surface) => {
      apiDelete.mockResolvedValue(undefined);
      mountChat(surface);
      const dialog = await chooseKick(surface);
      expect(dialog).toHaveTextContent("lower will be removed");
      expect(apiDelete).not.toHaveBeenCalled();

      fireEvent.click(confirmIn(dialog));

      await waitFor(dialogGone);
      expect(apiDelete).toHaveBeenCalledTimes(1);
      expect(apiDelete).toHaveBeenCalledWith(
        "/api/servers/s-1/members/u-lower",
      );
    },
  );

  it("sends one request for a double click", async () => {
    apiDelete.mockReturnValue(new Promise(() => {}));
    mountChat("members");
    const confirm = confirmIn(await chooseKick("members"));

    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(apiDelete).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the dialog is cancelled", async () => {
    mountChat("messages");
    const dialog = await chooseKick("messages");

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(dialogGone);
    expect(apiDelete).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the error when refused", async () => {
    apiDelete.mockRejectedValue(
      Object.assign(new Error("Forbidden"), { status: 403 }),
    );
    mountChat("members");
    const dialog = await chooseKick("members");

    fireEvent.click(confirmIn(dialog));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /kick this member/i,
    );
    expect(apiDelete).toHaveBeenCalledTimes(1);
  });

  // The server you were looking at when you chose Kick, not the current one.
  it("kicks from the server the menu was opened in", async () => {
    apiDelete.mockResolvedValue(undefined);
    mountChat("members");
    const dialog = await chooseKick("members");

    useChatStore.setState({ activeServerId: "s-2" });
    fireEvent.click(confirmIn(dialog));

    await waitFor(dialogGone);
    expect(apiDelete).toHaveBeenCalledWith("/api/servers/s-1/members/u-lower");
  });

  it.each(["members", "messages"] as const)(
    "hands the %s no Kick without the right",
    (surface) => {
      mountChat(surface, []);
      expect(screen.queryByText(`Kick from ${surface}`)).toBeNull();
    },
  );
});

describe("chat: Ban from a menu", () => {
  it("bans from the server the menu was opened in", async () => {
    mountChat("members");
    fireEvent.click(
      await screen.findByRole("button", { name: "Ban from members" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Ban member" });

    act(() => useChatStore.setState({ activeServerId: "s-2" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Ban lower" }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith("/api/servers/s-1/bans", {
        user_id: "u-lower",
        reason: undefined,
      }),
    );
    expect(apiPost).not.toHaveBeenCalledWith(
      "/api/servers/s-2/bans",
      expect.anything(),
    );
  });
});
