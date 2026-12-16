// @vitest-environment jsdom

/**
 * /chat for one account while the record holds another: the blocked screen
 * covers the chat, and the first account's messages stay out of sight and
 * out of the accessibility tree. The real auth record; only the network and
 * the chat shell's children are faked.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
    <ul aria-label="Messages">
      <li>A message only the first account may read</li>
    </ul>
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(null, { status: 404 })),
  );
});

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

function expectFirstAccountChatConcealed() {
  expect(screen.queryByRole("list", { name: "Messages" })).toBeNull();
  const list = screen.getByText("A message only the first account may read");
  const shell = list.closest("[inert]");
  expect(shell).not.toBeNull();
  expect((shell as HTMLElement).hidden).toBe(true);
}

it("keeps the first account's chat concealed when another account signs in", async () => {
  const { desktop, ChatLayout } = await signedInAs("user-a", "tok_a");
  render(<ChatLayout userId="user-a" />);
  expect(screen.getByRole("list", { name: "Messages" })).toBeInTheDocument();

  await act(async () => {
    expect(await desktop.acceptExplicitSignIn("tok_b", "user-b")).toBe(true);
  });

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expectFirstAccountChatConcealed();
});

it("keeps the first account's chat concealed when its route opens over another account", async () => {
  const { ChatLayout } = await signedInAs("user-b", "tok_b");

  render(<ChatLayout userId="user-a" />);

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expectFirstAccountChatConcealed();
});

it("keeps it concealed when the page comes back from the back/forward cache", async () => {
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

  expectFirstAccountChatConcealed();
});
