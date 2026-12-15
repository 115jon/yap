// @vitest-environment jsdom

import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { useTheme } from "next-themes";
import { beforeEach, expect, it, vi } from "vitest";
import ThemePreferenceBootstrap from "@/components/ThemePreferenceBootstrap";
import { ChatLayout } from "../ChatLayout";

const mocks = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  patch: vi.fn().mockResolvedValue(undefined),
  setTheme: vi.fn(),
  getVerifiedBootstrapSignal:
    vi.fn<(userId: string) => AbortSignal | undefined>(),
  state: {
    user: { id: "retained-user", theme_sync_enabled: true },
    dispatch: vi.fn(),
  },
}));

vi.mock("@/lib/api-client", () => ({ apiPatch: mocks.patch }));
vi.mock("@/stores/chat-store", () => ({
  useChatStore: Object.assign(
    (select: (state: typeof mocks.state) => unknown) => select(mocks.state),
    {
      getState: () => ({
        actions: {
          getVerifiedBootstrapSignal: mocks.getVerifiedBootstrapSignal,
        },
      }),
    },
  ),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark", setTheme: mocks.setTheme }),
}));
vi.mock("@/components/chat/ChatPageClient", () => ({
  default: function ChatPage() {
    const { theme } = useTheme();
    useEffect(() => {
      void mocks.bootstrap();
    }, []);
    return <div data-testid="chat" data-theme={theme} />;
  },
}));
vi.mock("@/components/chat/ChatGateway", () => ({ ChatGateway: () => null }));
vi.mock("@/components/chat/PendingDeletionGate", () => ({
  PendingDeletionGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/chat/ConnectionOverlay", () => ({
  ConnectionOverlay: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/chat/ConnectionReturn", () => ({
  ConnectionReturn: () => null,
}));
vi.mock("@/components/chat/ImageViewerModal", () => ({
  ImageViewerModal: () => null,
}));
vi.mock("@/components/chat/SettingsHost", () => ({ SettingsHost: () => null }));
vi.mock("@/components/CommandMenu", () => ({ default: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.user = { id: "retained-user", theme_sync_enabled: true };
  mocks.getVerifiedBootstrapSignal.mockReturnValue(undefined);
});

it("keeps the local theme while bootstrap verifies the user before a seed PATCH", async () => {
  const bootstrap = Promise.withResolvers<void>();
  mocks.bootstrap.mockReturnValue(bootstrap.promise);
  render(<ChatLayout userId="current-user" />);

  expect(mocks.bootstrap).toHaveBeenCalledOnce();
  expect(screen.getByTestId("chat")).toHaveAttribute("data-theme", "dark");
  expect(mocks.patch).not.toHaveBeenCalled();
  expect(mocks.setTheme).not.toHaveBeenCalled();
  await act(async () => bootstrap.resolve());
  expect(mocks.patch).not.toHaveBeenCalled();
});

it("seeds the theme only for the profile verified by bootstrap", async () => {
  const controller = new AbortController();
  mocks.getVerifiedBootstrapSignal.mockImplementation((userId) =>
    userId === "current-user" ? controller.signal : undefined,
  );
  const { rerender } = render(<ThemePreferenceBootstrap />);
  expect(mocks.patch).not.toHaveBeenCalled();

  mocks.state.user = { id: "current-user", theme_sync_enabled: true };
  rerender(<ThemePreferenceBootstrap />);
  await waitFor(() =>
    expect(mocks.patch).toHaveBeenCalledWith(
      "/api/update-profile",
      { themePreference: "dark", themeSyncEnabled: true },
      { signal: controller.signal },
    ),
  );
});
