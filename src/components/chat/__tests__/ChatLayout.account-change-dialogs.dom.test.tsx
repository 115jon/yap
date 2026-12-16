// @vitest-environment jsdom

/**
 * Dialogs the chat renders into the body: when another account signs in
 * while one is open, the blocked screen offers only Reload, so the chat goes
 * and its dialogs go with it, and focus lands on Reload. The real image
 * viewer, quick switcher and settings dialog, on a route that names its user
 * and on a "web" one; the network and the rest of the shell are faked.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// Each test loads the real dialogs afresh.
vi.setConfig({ testTimeout: 30_000 });

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_account_change",
  getKovaAuthUrl: () => "https://auth.test",
}));
vi.mock("@tanstack/react-router", () => ({
  Navigate: () => null,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/components/chat/ChatGateway", () => ({ ChatGateway: () => null }));
vi.mock("@/components/chat/ChatPageClient", () => ({
  default: ({ concealed }: { concealed?: boolean }) =>
    concealed ? null : <p>The first account's chat</p>,
}));
vi.mock("@/components/chat/ConnectionReturn", () => ({
  ConnectionReturn: () => null,
}));
vi.mock("@/components/chat/ConnectionOverlay", () => ({
  ConnectionOverlay: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/chat/PendingDeletionGate", () => ({
  PendingDeletionGate: ({ children }: { children: ReactNode }) => children,
}));
// The real settings dialog, for a signed-in user the SDK has loaded.
vi.mock("@kova/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@kova/react")>()),
  useAuth: () => ({ userId: "user-a", isLoaded: true, isSignedIn: true }),
  useUser: () => ({
    user: { id: "user-a", username: "first-account" },
    isLoaded: true,
    isSignedIn: true,
  }),
  useLinkedAccounts: () => ({ accounts: [], isLoaded: true, error: null }),
  useKovaAuth: () => ({ isLoaded: true }),
}));

beforeAll(async () => {
  // Compile the real dialogs once, before any test's clock starts: cold, in
  // a long run, it can take most of a test's time.
  await import("../ChatLayout");
  await import("@/components/chat/SettingsModal");
}, 180_000);

beforeEach(() => {
  // jsdom lacks it; the quick switcher's list scrolls its selection into view.
  Element.prototype.scrollIntoView = () => {};
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(unansweredGrants));
});

/**
 * The server has not answered who a new account generation is (its media
 * grant is still on the way); nothing else is served.
 */
function unansweredGrants(input: RequestInfo | URL): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/api/media/grant")) return new Promise(() => {});
  return Promise.resolve(Response.json(null, { status: 404 }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The route's user: named, or "web" (the browser's record decides). */
let route = "user-a";

async function firstAccountChat() {
  vi.resetModules();
  const state = await import("@/lib/auth-state");
  state.resetAuthStateForTests();
  const desktop = await import("@/lib/desktop-auth");
  expect(await desktop.acceptExplicitSignIn("tok_a", "user-a")).toBe(true);
  const { ChatLayout } = await import("../ChatLayout");
  render(<ChatLayout userId={route} />);
  return desktop;
}

async function expectOnlyReloadOffered(desktop: {
  acceptExplicitSignIn(token: string, userId: string): Promise<boolean>;
}) {
  await act(async () => {
    expect(await desktop.acceptExplicitSignIn("tok_b", "user-b")).toBe(true);
  });
  const reload = await screen.findByRole("button", { name: "Reload" });
  expect(screen.getByText("Signed in as someone else")).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(reload);
}

/** Another tab's write to the record. A new account generation unless `sameAccount`. */
function writeFromAnotherTab(
  next: {
    state: "signed-in" | "signed-out";
    token?: string;
    userId?: string;
    expiresAt?: number;
  },
  sameAccount = false,
) {
  const current = JSON.parse(localStorage.getItem("yap:auth")!) as {
    rev: number;
    epoch?: number;
  };
  const rev = current.rev + 1;
  const newValue = JSON.stringify({
    ...next,
    rev,
    nonce: crypto.randomUUID(),
    epoch: sameAccount ? (current.epoch ?? current.rev) : rev,
  });
  act(() => {
    localStorage.setItem("yap:auth", newValue);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "yap:auth",
        newValue,
        storageArea: localStorage,
      }),
    );
  });
}

async function openFirstAccountDialogs() {
  const { useImageViewerStore } = await import("@/stores/useImageViewerStore");
  act(() => {
    useImageViewerStore.getState().actions.open([
      {
        id: "attachment-a",
        filename: "first-account-photo.png",
        file_key: "first-account-photo.png",
        content_type: "image/png",
        size_bytes: 1,
        url: "https://media.test/first-account-photo.png",
      },
    ]);
  });
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  act(() => {
    window.dispatchEvent(new Event("open-command-menu"));
  });
  expect(
    await screen.findByPlaceholderText("Jump to a channel, person or server"),
  ).toBeInTheDocument();
  await openSettings();
}

async function openSettings() {
  const { useSettingsDialogStore } =
    await import("@/stores/useSettingsDialogStore");
  act(() => {
    useSettingsDialogStore.getState().openSettings();
  });
  // Its chunk loads on first use: slow in a cold test run.
  expect(
    await screen.findByLabelText("Search settings", undefined, {
      timeout: 15_000,
    }),
  ).toBeInTheDocument();
}

function pageTransition(type: "pagehide" | "pageshow") {
  act(() => {
    window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
  });
}

function expectNothingOfTheFirstAccount() {
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.queryByPlaceholderText("Jump to a channel, person or server"),
  ).toBeNull();
  expect(screen.queryByText("The first account's chat")).toBeNull();
  expect(screen.queryByLabelText("Search settings")).toBeNull();
  expect(document.body.textContent).not.toContain("first-account-photo");
  expect(document.querySelector('img[src*="first-account-photo"]')).toBeNull();
}

describe.each([
  ["a route that names its user", "user-a"],
  ["a web route", "web"],
])("on %s", (_name, userId) => {
  beforeEach(() => {
    route = userId;
  });

  it("closes the first account's image viewer when another account signs in", async () => {
    const desktop = await firstAccountChat();
    const { useImageViewerStore } =
      await import("@/stores/useImageViewerStore");
    act(() => {
      useImageViewerStore.getState().actions.open([
        {
          id: "attachment-a",
          filename: "first-account-photo.png",
          file_key: "first-account-photo.png",
          content_type: "image/png",
          size_bytes: 1,
          url: "https://media.test/first-account-photo.png",
        },
      ]);
    });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    await expectOnlyReloadOffered(desktop);
    expect(document.body.textContent).not.toContain("first-account-photo");
    expect(
      document.querySelector('img[src*="first-account-photo"]'),
    ).toBeNull();
  });

  it("closes the first account's quick switcher when another account signs in", async () => {
    const desktop = await firstAccountChat();
    act(() => {
      window.dispatchEvent(new Event("open-command-menu"));
    });
    expect(
      await screen.findByPlaceholderText("Jump to a channel, person or server"),
    ).toBeInTheDocument();

    await expectOnlyReloadOffered(desktop);
    expect(
      screen.queryByPlaceholderText("Jump to a channel, person or server"),
    ).toBeNull();
  });

  it("closes the first account's settings when another account signs in", async () => {
    const desktop = await firstAccountChat();
    await openSettings();

    await expectOnlyReloadOffered(desktop);
    expect(screen.queryByLabelText("Search settings")).toBeNull();
  });

  it("draws none of the first account's dialogs while a new account is checked after the back/forward cache, and brings the chat back for the same user", async () => {
    await firstAccountChat();
    await openFirstAccountDialogs();

    pageTransition("pagehide");
    writeFromAnotherTab({ state: "signed-in", token: "tok_c" });
    pageTransition("pageshow");

    expect(
      await screen.findByText("Checking your session…"),
    ).toBeInTheDocument();
    expectNothingOfTheFirstAccount();

    writeFromAnotherTab(
      { state: "signed-in", token: "tok_c", userId: "user-a" },
      true,
    );

    expect(await screen.findByText("The first account's chat")).toBeVisible();
    expect(screen.queryByText("Checking your session…")).toBeNull();
  });

  it("draws none of the first account's dialogs while a session that came back from the back/forward cache is restored", async () => {
    await firstAccountChat();
    await openFirstAccountDialogs();

    pageTransition("pagehide");
    // The session check it starts stays on its way.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    writeFromAnotherTab(
      {
        state: "signed-in",
        token: "tok_a",
        userId: "user-a",
        expiresAt: Date.now() - 1,
      },
      true,
    );
    pageTransition("pageshow");

    expect(
      await screen.findByText("Checking your session…"),
    ).toBeInTheDocument();
    expectNothingOfTheFirstAccount();
  });

  it("takes the first account's dialogs out of the body before the page goes into the back/forward cache", async () => {
    await firstAccountChat();
    await openFirstAccountDialogs();

    pageTransition("pagehide");

    // What the cache snapshot holds: nothing of the first account.
    expectNothingOfTheFirstAccount();

    pageTransition("pageshow");

    expect(await screen.findByText("The first account's chat")).toBeVisible();
  });
});
