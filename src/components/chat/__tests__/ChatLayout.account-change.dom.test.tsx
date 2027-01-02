// @vitest-environment jsdom

/**
 * /chat for one account while the record holds another: the blocked screen
 * replaces the chat, so the first account's messages leave the page. The real auth record; only the network and
 * the chat shell's children are faked.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// The slow first load happens here, outside any test's time limit.
import "../ChatLayout";
import "@/components/chat/SessionBlockedPanel";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_account_change",
  getKovaAuthUrl: () => "https://auth.test",
}));
vi.mock("@tanstack/react-router", () => ({
  Navigate: () => null,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/components/CommandMenu", () => ({ default: () => null }));
vi.mock("@/components/chat/ChatGateway", () => ({ ChatGateway: () => null }));
vi.mock("@/components/chat/ChatPageClient", () => ({
  default: () => (
    <>
      <ul aria-label="Messages">
        <li>A message only the first account may read</li>
      </ul>
      <textarea aria-label="Message" />
      <button type="button">Reply</button>
      <input type="checkbox" aria-label="Pin" />
    </>
  ),
}));
vi.mock("@/components/chat/ConnectionReturn", () => ({
  ConnectionReturn: () => null,
}));
vi.mock("@/components/chat/ConnectionOverlay", () => ({
  ConnectionOverlay: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/chat/ImageViewerModal", () => ({
  ImageViewerModal: () => null,
}));
vi.mock("@/components/chat/PendingDeletionGate", () => ({
  PendingDeletionGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/chat/SettingsHost", () => ({
  SettingsHost: () => null,
}));

beforeEach(() => {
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

async function signedInAs(userId: string, token: string) {
  vi.resetModules();
  const state = await import("@/lib/auth-state");
  state.resetAuthStateForTests();
  const desktop = await import("@/lib/desktop-auth");
  expect(await desktop.acceptExplicitSignIn(token, userId)).toBe(true);
  const { ChatLayout } = await import("../ChatLayout");
  return { desktop, ChatLayout };
}

function expectFirstAccountChatGone() {
  expect(screen.queryByRole("list", { name: "Messages" })).toBeNull();
  expect(
    screen.queryByText("A message only the first account may read"),
  ).toBeNull();
}

it("takes the first account's chat away when another account signs in", async () => {
  const { desktop, ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  expect(screen.getByRole("list", { name: "Messages" })).toBeInTheDocument();

  await act(async () => {
    expect(await desktop.acceptExplicitSignIn("tok_b", "user-b")).toBe(true);
  });

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expectFirstAccountChatGone();
});

it("takes the first account's chat away when its route opens over another account", async () => {
  const { ChatLayout } = await signedInAs("user-b", "tok_b");

  render(<ChatLayout userId="user-a" />);

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expectFirstAccountChatGone();
});

it("keeps it away when the page comes back from the back/forward cache", async () => {
  const { ChatLayout } = await signedInAs("user-b", "tok_b");
  render(<ChatLayout userId="user-a" />);
  await screen.findByText("Signed in as someone else");

  act(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });

  expectFirstAccountChatGone();
});

/**
 * Another tab's write to the record, as this tab hears it. A new account
 * generation unless `sameAccount`.
 */
function writeFromAnotherTab(
  next: { state: "signed-in" | "signed-out"; token?: string; userId?: string },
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

// "web": the document request carried no credentials, so the route names no
// user and the view compares against the account it first showed.

it("keeps a web view's chat from another account that signs in in another tab", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="web" />);
  expect(screen.getByRole("list", { name: "Messages" })).toBeInTheDocument();

  writeFromAnotherTab({ state: "signed-in", token: "tok_b", userId: "user-b" });

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expectFirstAccountChatGone();
});

it("keeps a web view's chat from another account when it returns from the back/forward cache", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="web" />);
  expect(screen.getByRole("list", { name: "Messages" })).toBeInTheDocument();

  act(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
  });
  writeFromAnotherTab({ state: "signed-in", token: "tok_b", userId: "user-b" });
  act(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expectFirstAccountChatGone();
});

it("remembers a web view's account across a sign-out, and refuses the next account", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="web" />);

  writeFromAnotherTab({ state: "signed-out" });
  expect(screen.queryByText("Signed in as someone else")).toBeNull();

  writeFromAnotherTab({ state: "signed-in", token: "tok_b", userId: "user-b" });

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expectFirstAccountChatGone();
});

it("refuses a web view's chat when a new generation names an account the view never learned", async () => {
  vi.resetModules();
  const state = await import("@/lib/auth-state");
  state.resetAuthStateForTests();
  // An older build's bearer, taken over at start: nobody has named it yet.
  const adopted = await state.transition(
    0,
    { state: "signed-in", token: "tok_a" },
    { legacyAdoption: true },
  );
  expect(adopted.ok).toBe(true);
  const { ChatLayout } = await import("../ChatLayout");
  render(<ChatLayout userId="web" />);
  expect(screen.getByRole("list", { name: "Messages" })).toBeInTheDocument();

  writeFromAnotherTab({ state: "signed-in", token: "tok_b", userId: "user-b" });

  // It can't say who signed in: only that the session changed.
  expect(await screen.findByText("Your session changed")).toBeInTheDocument();
  expect(screen.queryByText("Signed in as someone else")).toBeNull();
  expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  expectFirstAccountChatGone();
});

it("holds a web view's chat while a new account is unidentified, and shows it again once it is the same user", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="web" />);

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });

  expect(await screen.findByText("Checking your session…")).toBeInTheDocument();
  expectFirstAccountChatGone();

  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-a" },
    true,
  );

  expect(
    await screen.findByRole("list", { name: "Messages" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Signed in as someone else")).toBeNull();
});

it("holds a named route's chat while a new account is unidentified, and shows it again once it is the same user", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  expect(screen.getByRole("list", { name: "Messages" })).toBeInTheDocument();

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });

  expect(await screen.findByText("Checking your session…")).toBeInTheDocument();
  expectFirstAccountChatGone();

  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-a" },
    true,
  );

  expect(
    await screen.findByRole("list", { name: "Messages" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Signed in as someone else")).toBeNull();
});

it("refuses a named route's chat once the new account is identified as another user", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });
  await screen.findByText("Checking your session…");
  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-b" },
    true,
  );

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expectFirstAccountChatGone();
});

/** The server's media grant names the account behind the session. */
function grantFor(userId: string) {
  return Response.json({
    userId,
    key: "grant-key",
    issuedAt: Date.now(),
    expiresAt: Date.now() + 3_600_000,
  });
}

function answerGrants(...answers: (() => Response)[]) {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("/api/media/grant"))
        return Response.json(null, { status: 404 });
      requests.push(url);
      return (
        answers.shift() ?? (() => Response.json(null, { status: 503 }))
      )();
    }),
  );
  return requests;
}

it("asks the server who a new account generation is, and shows the chat again for the same user", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  const grants = answerGrants(() => grantFor("user-a"));

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });

  expect(
    await screen.findByRole("list", { name: "Messages" }),
  ).toBeInTheDocument();
  expect(grants).toHaveLength(1);
  expect(JSON.parse(localStorage.getItem("yap:auth")!)).toMatchObject({
    token: "tok_c",
    userId: "user-a",
  });
});

it("refuses the chat when the server names another account for the new generation", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="web" />);
  answerGrants(() => grantFor("user-b"));

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expectFirstAccountChatGone();
});

it("offers Reload when the server can't say who the new generation is, and Retry asks it again", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  const grants = answerGrants(
    () => Response.json(null, { status: 503 }),
    () => grantFor("user-a"),
  );

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });

  await screen.findByRole("button", { name: "Reload" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Retry" }),
  );
  expect(screen.getByText("Yap couldn't check your session")).toBeVisible();
  expectFirstAccountChatGone();

  await act(async () => {
    screen.getByRole("button", { name: "Retry" }).click();
  });

  expect(
    await screen.findByRole("list", { name: "Messages" }),
  ).toBeInTheDocument();
  // A real request each time, not the failure backoff's cached answer.
  expect(grants).toHaveLength(2);
});

it("moves focus to the checking screen when the chat hides, and into the chat's message box when it returns", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  screen.getByRole("textbox", { name: "Message" }).focus();

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });

  await screen.findByText("Checking your session…");
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "Session recovery" }),
  );

  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-a" },
    true,
  );

  const message = await screen.findByRole("textbox", { name: "Message" });
  expect(document.activeElement).toBe(message);
});

it("leaves focus where it was when it wasn't in the chat as the chat hid", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  expect(document.activeElement).toBe(document.body);

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });
  await screen.findByText("Checking your session…");
  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-a" },
    true,
  );

  const message = await screen.findByRole("textbox", { name: "Message" });
  // No keyboard opens for someone who wasn't typing.
  expect(document.activeElement).not.toBe(message);
});
it("doesn't bring focus back to the message box when it was on a chat button", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  screen.getByRole("button", { name: "Reply" }).focus();

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });
  await screen.findByText("Checking your session…");
  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-a" },
    true,
  );

  const message = await screen.findByRole("textbox", { name: "Message" });
  expect(document.activeElement).not.toBe(message);
});

it("doesn't bring focus back to the message box when it was on a chat checkbox", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  screen.getByRole("checkbox", { name: "Pin" }).focus();

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });
  await screen.findByText("Checking your session…");
  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-a" },
    true,
  );

  const message = await screen.findByRole("textbox", { name: "Message" });
  expect(document.activeElement).not.toBe(message);
});

/** A toast with the first account's content, and an app-level one. */
async function showToasts() {
  const { Toaster, toast } = await import("@/components/ui/toast");
  render(<Toaster />);
  act(() => {
    toast.info("A mention only the first account may read", { account: true });
    toast.info("A new version of Yap is ready");
  });
  await screen.findByText("A mention only the first account may read");
  return toast;
}

it("takes the first account's toasts down when another account signs in, and leaves the app's", async () => {
  const { desktop, ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  const toast = await showToasts();

  await act(async () => {
    expect(await desktop.acceptExplicitSignIn("tok_b", "user-b")).toBe(true);
  });

  await screen.findByText("Signed in as someone else");
  await waitFor(() =>
    expect(
      screen.queryByText("A mention only the first account may read"),
    ).toBeNull(),
  );
  expect(screen.getByText("A new version of Yap is ready")).toBeInTheDocument();
  act(() => {
    toast.dismiss();
  });
});

it("takes the account's toasts down when it signs out in another tab", async () => {
  const { ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  const toast = await showToasts();

  writeFromAnotherTab({ state: "signed-out" });

  await waitFor(() =>
    expect(
      screen.queryByText("A mention only the first account may read"),
    ).toBeNull(),
  );
  expect(screen.getByText("A new version of Yap is ready")).toBeInTheDocument();
  act(() => {
    toast.dismiss();
  });
});
