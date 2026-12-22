// @vitest-environment jsdom

/**
 * The chat fills the window only if every box above it passes the height
 * down. jsdom has no layout, so this checks the one box ChatLayout adds.
 */

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_fill_window",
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

it("gives the chat the full height of its page", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(null, { status: 404 })),
  );
  const { ChatLayout } = await import("../ChatLayout");

  const { container } = render(<ChatLayout userId="user-1" />);
  const wrapper = (await screen.findByTestId("chat")).parentElement;

  expect(wrapper?.parentElement).toBe(container);
  expect(wrapper).toHaveClass("h-full");
  vi.unstubAllGlobals();
});
