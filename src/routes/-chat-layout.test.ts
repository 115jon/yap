import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const routeSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "chat.tsx"),
  "utf8",
);
const layoutSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../components/chat/ChatLayout.tsx",
  ),
  "utf8",
);
const pageLogicSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../components/chat/useChatPageLogic.ts",
  ),
  "utf8",
);
const chatPageSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../components/chat/ChatPageClient.tsx",
  ),
  "utf8",
);

describe("chat layout ownership", () => {
  it("keeps ChatPageClient under one stable route owner", () => {
    expect(routeSource).not.toContain("<Outlet />");
    expect(layoutSource).not.toContain("<Outlet />");
    expect(layoutSource.match(/<ChatPageClient\b[^>]*\/>/g)).toHaveLength(1);
  });

  it("renders the signed-in shell in the browser only", () => {
    // The Worker build leaves the shell out (vite.config.ts importProtection),
    // so the server may not render it; it sends the splash instead.
    expect(routeSource).toContain('ssr: "data-only"');
    expect(routeSource).toContain("pendingComponent: SplashScreen");
    expect(routeSource).not.toContain("ChatPageClient");
  });

  it("synchronizes channel URLs through the router", () => {
    expect(pageLogicSource).toContain("useNavigate");
    expect(pageLogicSource).toContain("navigate({ to: path");
  });

  it("does not remount ChatArea when the active channel changes", () => {
    expect(chatPageSource).not.toContain("key={activeChannelId}");
  });
});
