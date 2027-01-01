// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { resetAuthStateForTests } from "@/lib/auth-state";
import { useChatStore } from "@/stores/chat-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsAccountTab from "../SettingsAccountTab";
import UserAccountPopover from "../UserAccountPopover";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@kova/react", () => ({
  useUser: () => ({ isLoaded: true, user: null }),
}));
vi.mock("@/lib/api-client", async (original) => ({
  ...(await original<typeof import("@/lib/api-client")>()),
  apiGet: mocks.apiGet,
  apiPatch: mocks.apiPatch,
  apiPost: mocks.apiPost,
}));
vi.mock("@/components/ui/toast", () => ({
  toast: { dismiss: vi.fn(), error: mocks.toastError },
}));
vi.mock("../AvatarPickerModal", () => ({ AvatarPickerModal: () => null }));
vi.mock("../AvatarFrameEditor", () => ({ AvatarFrameEditor: () => null }));
vi.mock("../collectibles/CollectiblePicker", () => ({
  CollectiblePicker: () => null,
}));

const refused = () => Object.assign(new Error("log text"), { status: 500 });
const sent = () =>
  mocks.apiPost.mock.calls
    .filter(([url]) => url === "/api/presence")
    .map(([, body]) => body.custom_status);
const settle = () =>
  act(async () => void (await new Promise((r) => setTimeout(r, 20))));

function Popover() {
  const user = useChatStore((state) => state.user);
  const updateStatus = useChatStore((state) => state.actions.updateStatus);
  return user ? (
    <UserAccountPopover
      user={user}
      anchorEl={document.body}
      onClose={vi.fn()}
      updateStatus={updateStatus}
      onOpenProfileEditor={vi.fn()}
    />
  ) : null;
}

const inTooltips = (ui: React.ReactElement) =>
  render(<TooltipProvider>{ui}</TooltipProvider>);

async function typeInPopover(text: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: /custom status/i }),
  );
  const input = screen.getByRole("textbox", { name: "Custom status" });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
}

describe("saving a custom status again after a failed save", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    resetAuthStateForTests();
    mocks.toastError.mockReset();
    mocks.apiPost.mockReset().mockResolvedValue({});
    mocks.apiPatch.mockReset().mockResolvedValue({ ok: true });
    mocks.apiGet.mockReset().mockResolvedValue({
      id: "user-1",
      username: "jon",
      status: "online",
      custom_status: null,
    });
    useChatStore.setState({
      user: {
        id: "user-1",
        username: "jon",
        display_name: "Jon",
        status: "online",
      } as never,
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("sends the same text again from the account menu", async () => {
    inTooltips(<Popover />);
    mocks.apiPost.mockRejectedValueOnce(refused());
    await typeInPopover("Shipping");
    expect(sent()).toEqual(["Shipping"]);
    expect(mocks.toastError).toHaveBeenCalled();

    await typeInPopover("Shipping");
    expect(sent()).toEqual(["Shipping", "Shipping"]);
  });

  it("sends a clear again from the account menu", async () => {
    useChatStore.setState((state) => ({
      user: { ...state.user!, custom_status: "Shipping" },
    }));
    inTooltips(<Popover />);
    mocks.apiPost.mockRejectedValueOnce(refused());
    await typeInPopover("");
    expect(sent()).toEqual([null]);

    await typeInPopover("");
    expect(sent()).toEqual([null, null]);
  });

  it("sends the same text again from the profile editor", async () => {
    inTooltips(<SettingsAccountTab onClose={() => {}} />);
    mocks.apiPost.mockRejectedValueOnce(refused());
    fireEvent.change(screen.getByRole("textbox", { name: "Custom status" }), {
      target: { value: "Shipping" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent()).toEqual(["Shipping"]));
    await settle();

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent()).toEqual(["Shipping", "Shipping"]));
  });

  it("sends a clear after a save that never answered", async () => {
    inTooltips(<Popover />);
    mocks.apiPost.mockRejectedValueOnce(new DOMException("", "TimeoutError"));
    await typeInPopover("Shipping");
    expect(useChatStore.getState().user?.custom_status ?? null).toBeNull();

    await typeInPopover("");
    expect(sent()).toEqual(["Shipping", null]);
  });

  it("sends a text that is saved but not shown to others again", async () => {
    inTooltips(<Popover />);
    mocks.apiPost.mockRejectedValueOnce(
      Object.assign(refused(), { status: 503, code: "STATUS_NOT_APPLIED" }),
    );
    await typeInPopover("Shipping");
    await typeInPopover("Shipping");
    expect(sent()).toEqual(["Shipping", "Shipping"]);
  });

  it("sends nothing when the saved text did not change", async () => {
    inTooltips(<Popover />);
    await typeInPopover("Shipping");
    await typeInPopover("Shipping");
    expect(sent()).toEqual(["Shipping"]);
  });

  it("compares with a status another device set meanwhile", async () => {
    inTooltips(<Popover />);
    await typeInPopover("A");
    act(() =>
      useChatStore.getState().dispatch({
        type: "UPDATE_USER_STATUS",
        userId: "user-1",
        status: "online",
        customStatus: "B",
      }),
    );
    await settle();
    await typeInPopover("A");
    expect(sent()).toEqual(["A", "A"]);
  });

  it("keeps the typed text in the open profile editor", async () => {
    inTooltips(<SettingsAccountTab onClose={() => {}} />);
    let fail = (_error: unknown) => {};
    mocks.apiPost.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    const field = screen.getByRole("textbox", { name: "Custom status" });
    fireEvent.change(field, { target: { value: "Shipping" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent()).toEqual(["Shipping"]));
    await settle();
    expect(screen.getByText("Changes saved")).toBeInTheDocument();

    await act(async () => fail(refused()));
    expect(field).toHaveValue("Shipping");
    expect(screen.queryByText("Changes saved")).toBeNull();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(field).toHaveValue("");
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });

  it("opens on the saved status when the save failed after closing", async () => {
    const editor = inTooltips(<SettingsAccountTab onClose={() => {}} />);
    let fail = (_error: unknown) => {};
    mocks.apiPost.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Custom status" }), {
      target: { value: "Shipping" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent()).toEqual(["Shipping"]));
    await settle();
    editor.unmount();
    await act(async () => fail(refused()));
    expect(mocks.toastError).toHaveBeenCalled();

    inTooltips(<SettingsAccountTab onClose={() => {}} />);
    expect(screen.getByRole("textbox", { name: "Custom status" })).toHaveValue(
      "",
    );
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });

  it("sends a status not shown to others again with another change", async () => {
    inTooltips(<SettingsAccountTab onClose={() => {}} />);
    mocks.apiPost.mockRejectedValueOnce(
      Object.assign(refused(), { status: 503, code: "STATUS_NOT_APPLIED" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Custom status" }), {
      target: { value: "Shipping" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent()).toEqual(["Shipping"]));
    await settle();

    fireEvent.change(screen.getByRole("textbox", { name: "Pronouns" }), {
      target: { value: "they/them" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent()).toEqual(["Shipping", "Shipping"]));
  });

  const presence = (status: "online" | "dnd", customStatus: string | null) =>
    act(() =>
      useChatStore.getState().dispatch({
        type: "UPDATE_USER_STATUS",
        userId: "user-1",
        status,
        customStatus,
      }),
    );
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  const type = (field: string, value: string) =>
    fireEvent.change(screen.getByRole("textbox", { name: field }), {
      target: { value },
    });

  it("can clear a status whose save got no answer in the profile editor", async () => {
    const server = { status: "online", custom_status: "Shipping" };
    mocks.apiGet.mockImplementation(async (url: string) =>
      url === "/api/presence" ? server : { id: "user-1", username: "jon" },
    );
    inTooltips(<SettingsAccountTab onClose={() => {}} />);
    mocks.apiPost.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    type("Custom status", "Shipping");
    save();
    await waitFor(() => expect(sent()).toEqual(["Shipping"]));
    await settle();
    expect(screen.queryByText("Unsaved changes")).toBeNull();

    type("Custom status", "");
    save();
    await waitFor(() => expect(sent()).toEqual(["Shipping", null]));
  });

  it("keeps the online status another device set during a profile save", async () => {
    inTooltips(<SettingsAccountTab onClose={() => {}} />);
    let saved = (_answer: unknown) => {};
    mocks.apiPatch.mockImplementationOnce(
      () => new Promise((resolve) => (saved = resolve)),
    );
    type("Custom status", "Shipping");
    save();
    presence("dnd", null);
    await act(async () => saved({ ok: true }));
    await waitFor(() =>
      expect(mocks.apiPost).toHaveBeenCalledWith(
        "/api/presence",
        { status: "dnd", custom_status: "Shipping" },
        expect.anything(),
      ),
    );
  });

  it("leaves what an account reload brought back during a save that fails", async () => {
    presence("online", "Old");
    mocks.apiGet.mockResolvedValue({
      id: "user-1",
      username: "jon",
      status: "online",
      custom_status: "Old",
    });
    inTooltips(<SettingsAccountTab onClose={() => {}} />);
    let fail = (_error: unknown) => {};
    mocks.apiPost.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    type("Custom status", "Shipping");
    save();
    await waitFor(() => expect(sent()).toEqual(["Shipping"]));
    await settle();
    await act(async () => fail(refused()));
    expect(useChatStore.getState().user?.custom_status).toBe("Old");
    expect(screen.getByRole("textbox", { name: "Custom status" })).toHaveValue(
      "Shipping",
    );
    save();
    await waitFor(() => expect(sent()).toEqual(["Shipping", "Shipping"]));
  });
});
