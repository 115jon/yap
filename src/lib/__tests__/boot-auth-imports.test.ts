import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// What the /chat boot loads of the auth code: a static import pulls a module
// into the boot chunks (or, from the early session checks, splits the SDK and
// the icon set out of the app chunk), so the rare parts stay behind import().

function source(path: string) {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

/** The modules a file imports for their values (type-only imports aside). */
function staticImports(path: string): string[] {
  return [
    ...source(path).matchAll(/^import\s+(type\s)?[^;]*?from\s+"([^"]+)";/gms),
  ].flatMap((match) => (match[1] ? [] : [match[2]]));
}

describe("auth code on the /chat boot path", () => {
  it.each(["lib/app-session-recovery.ts", "lib/session-recovery-requests.ts"])(
    "keeps the SDK's sign-in handlers out of %s",
    (path) => {
      expect(staticImports(path)).not.toContain("@/lib/auth-code-exchange");
      expect(staticImports(path)).toContain("@/lib/auth-exchange-status");
    },
  );

  it("loads the SDK's attempt handlers after the first paint", () => {
    expect(staticImports("lib/app-auth-provider.tsx")).not.toContain(
      "@/lib/auth-code-exchange",
    );
    expect(source("lib/app-auth-provider.tsx")).toContain(
      'import("@/lib/auth-code-exchange")',
    );
  });

  it("loads the pending-deletion screen and its sign-out only when shown", () => {
    const gate = staticImports("components/chat/PendingDeletionGate.tsx");
    expect(gate).not.toContain("@/lib/sign-out-to-sign-in");
    expect(gate).not.toContain("@/components/chat/PendingDeletionScreen");
    expect(source("components/chat/PendingDeletionGate.tsx")).toContain(
      'import("@/components/chat/PendingDeletionScreen")',
    );
  });

  it("keeps the mixed-build code in one module off the boot path", () => {
    expect(staticImports("lib/desktop-auth.ts")).not.toContain(
      "@/lib/legacy-auth-compat",
    );
    expect(source("lib/desktop-auth.ts")).toContain(
      'import("@/lib/legacy-auth-compat")',
    );
    expect(source("lib/legacy-auth-compat.ts")).toMatch(/REMOVE 14 days after/);
  });
});
