import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it("registers every auth v2 regression without skip, todo, or conditional execution", () => {
  const directory = new URL(".", import.meta.url);
  const forbidden = new Set([
    "skip",
    "todo",
    "skipIf",
    "runIf",
    "only",
    "fails",
  ]);
  const violations: string[] = [];

  for (const name of readdirSync(directory)) {
    if (!/\.test\.tsx?$/.test(name)) continue;
    const source = ts.createSourceFile(
      name,
      readFileSync(new URL(name, directory), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node: ts.Node) => {
      const property = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isElementAccessExpression(node) &&
            ts.isStringLiteral(node.argumentExpression)
          ? node.argumentExpression.text
          : undefined;
      if (property && forbidden.has(property)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        violations.push(`${name}:${line + 1} (${property})`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  expect(violations).toEqual([]);
});
