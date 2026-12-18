import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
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
    expect(source("lib/legacy-auth-compat.ts")).toMatch(
      /REMOVE ON \d{4}-\d{2}-\d{2}, 14 days after/,
    );
  });
});

const CARDS = /^(?:SignIn|SignUp|UserSecurity)$/;
const CARD_ENTRY = /^@kova\/react\/(?:sign-in|sign-up|user-security)$/;

/**
 * The imports and re-exports in `text` that would put an SDK card in the
 * chunk that holds them: a card (or the whole namespace) taken from the SDK
 * root, or any value import of a card's own entry. Type-only imports load
 * nothing and are allowed. Read by TypeScript's own parser, so comments,
 * strings and layout can't hide a statement or fake one.
 */
function cardImportViolations(text: string): string[] {
  if (!text.includes("@kova/react")) return [];
  const file = ts.createSourceFile(
    "source.tsx",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  /** A specifier that takes a card's value (`SignIn`, `SignIn as Card`). */
  const takesCard = (specifier: ts.ImportSpecifier | ts.ExportSpecifier) =>
    !specifier.isTypeOnly &&
    CARDS.test((specifier.propertyName ?? specifier.name).text);
  return file.statements.flatMap((node) => {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node))
      return [];
    const from = node.moduleSpecifier;
    if (!from || !ts.isStringLiteral(from)) return [];
    const statement = node.getText(file);
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.isTypeOnly) return [];
      if (CARD_ENTRY.test(from.text)) return [statement];
      if (from.text !== "@kova/react") return [];
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) return [statement];
      return bindings?.elements.some(takesCard) ? [statement] : [];
    }
    if (node.isTypeOnly) return [];
    if (CARD_ENTRY.test(from.text)) return [statement];
    if (from.text !== "@kova/react") return [];
    const clause = node.exportClause;
    if (!clause || ts.isNamespaceExport(clause)) return [statement];
    return clause.elements.some(takesCard) ? [statement] : [];
  });
}

describe("the SDK's cards", () => {
  /** App source files, tests aside. */
  function appSources(): string[] {
    return readdirSync(new URL("../../", import.meta.url), {
      recursive: true,
      encoding: "utf8",
    })
      .map((file) => file.replaceAll("\\", "/"))
      .filter(
        (file) =>
          /\.(?:ts|tsx)$/.test(file) &&
          !/(?:^|\/)__tests__\//.test(file) &&
          !/\.test\.tsx?$/.test(file),
      );
  }

  it("never load with the app code, from the SDK root or their own entries", () => {
    const offenders = appSources().flatMap((file) =>
      cardImportViolations(source(file)).map((found) => `${file}: ${found}`),
    );
    expect(offenders).toEqual([]);
  });

  it.each([
    'import { SignIn } from "@kova/react";',
    'import { useAuth, SignUp as Card } from "@kova/react";',
    'import {\n  useAuth,\n  UserSecurity,\n} from "@kova/react";',
    'export { SignIn } from "@kova/react";',
    'import * as Kova from "@kova/react";',
    'import Kova, * as K from "@kova/react";',
    'export * from "@kova/react";',
    'export * as Kova from "@kova/react";',
    'import { SignIn } from "@kova/react/sign-in";',
    'import { SignUp } from "@kova/react/sign-up";',
    'import { UserSecurity } from "@kova/react/user-security";',
    'import * as Card from "@kova/react/sign-in";',
    'import { type SignIn } from "@kova/react/sign-in";',
    'import "@kova/react/user-security";',
    "export { SignUp } from '@kova/react/sign-up';",
    'export * from "@kova/react/user-security";',
    'import {\n  useAuth, // the hook; SignIn comes "later";\n  SignIn,\n} from "@kova/react";',
    'import {\n  /* the card */ SignUp,\n} from "@kova/react";',
    '  import { UserSecurity } from "@kova/react";',
    '\timport * as Kova from "@kova/react";',
    '/* a note */ import { SignIn } from "@kova/react";',
  ])("catches %j", (statement) => {
    expect(cardImportViolations(`// a module\n${statement}\n`)).toHaveLength(1);
  });

  it.each([
    'import { useAuth, useUser } from "@kova/react";',
    'import { type SignIn, useAuth } from "@kova/react";',
    'import type { SignIn } from "@kova/react";',
    'import type { SignIn } from "@kova/react/sign-in";',
    'import type { UserSecurity } from "@kova/react/user-security";',
    'export type { SignUp } from "@kova/react/sign-up";',
    'const load = () => import("@kova/react/sign-in");',
    ' * `import { SignIn } from "@kova/react"` in a comment',
    '/*\nimport { SignIn } from "@kova/react";\n*/',
    '// import { SignIn } from "@kova/react";',
    "const note = \"import { SignIn } from '@kova/react'\";",
  ])("allows %j", (statement) => {
    expect(cardImportViolations(`// a module\n${statement}\n`)).toEqual([]);
  });

  it("load from their own SDK entries", () => {
    const cards = source("components/auth/kova-card-loaders.ts");
    expect(staticImports("components/auth/kova-card-loaders.ts")).not.toContain(
      "@kova/react/sign-in",
    );
    expect(cards).toContain('import("@kova/react/sign-in")');
    expect(cards).toContain('import("@kova/react/sign-up")');
  });
});
