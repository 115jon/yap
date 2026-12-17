// @vitest-environment jsdom

/** The blocked screen is fetched on demand; offline or after a deploy it may not load. */

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_blocked",
  getKovaAuthUrl: () => "https://auth.test",
}));
vi.mock("@tanstack/react-router", () => ({
  Navigate: () => null,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/components/CommandMenu", () => ({ default: () => null }));
vi.mock("@/components/chat/ChatGateway", () => ({ ChatGateway: () => null }));
vi.mock("@/components/chat/ChatPageClient", () => ({
  default: () => <div data-testid="chat" />,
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
vi.mock("@/components/chat/SessionBlockedPanel", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

it("offers a reload when the blocked screen itself fails to load", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(null, { status: 404 })),
  );
  const state = await import("@/lib/auth-state");
  expect(
    (
      await state.transition(0, {
        state: "signed-in",
        token: "tok_live",
        userId: "user-1",
      })
    ).ok,
  ).toBe(true);
  const { ChatLayout } = await import("../ChatLayout");

  // The route still names the account this record replaced.
  render(<ChatLayout userId="user-2" />);

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Yap couldn't load this screen.");
  expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  vi.unstubAllGlobals();
});
