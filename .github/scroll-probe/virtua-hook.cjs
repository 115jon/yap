// Puts calls to `globalThis.__v` into the list library of a throwaway checkout, so that the page can say what it
// decided. They only report: with no `__v` nothing differs.
// usage: node virtua-hook.cjs <virtua lib/index.js>
const fs = require("fs");
const file = process.argv[2];
let code = fs.readFileSync(file, "utf8");
if (code.includes("globalThis.__v")) process.exit(0);

const tell = (kind, data) =>
  `globalThis.__v && globalThis.__v("${kind}", ${data})`;
const hooks = [
  // Rows were measured: which, by how much, the anchor row, and how far it moved.
  [
    "r(n, $), C(o(e) - t), d = 3, f = !0;",
    `const V = globalThis.__v && n.map(([i, h]) => [i, o(i + 1) - o(i), h]); r(n, $), ${tell("sizes", "{ rows: V, anchor: e, moved: o(e) - t, mode: z, frozen: x, pending: _ }")}, C(o(e) - t), d = 3, f = !0;`,
  ],
  // The end of a scroll, and what was held back until then.
  [
    "d = 8, 0 !== v",
    `${tell("end", "{ pending: _, direction: v, mode: z }")}, d = 8, 0 !== v`,
  ],
  // The rows on the way are fixed, as a smooth scroll is asked for.
  [
    "x = e(n, n + $), d = 1;",
    `x = e(n, n + $), ${tell("freeze", "{ range: x, top: n, view: $, size: o(x[1] + 1) - o(x[1]) }")}, d = 1;`,
  ],
  [
    "e.h(8), r(p(o()), n);",
    `${tell("write", "{ top: p(o()), smooth: !!n }")}, e.h(8), r(p(o()), n);`,
  ],
  [
    "const [t, o] = e.C();",
    `const [t, o] = e.C(); t && ${tell("correct", "{ by: t, shift: o }")};`,
  ],
];
for (const [from, to] of hooks) {
  const found = code.split(from).length - 1;
  if (found !== 1) {
    console.log(`hook point found ${found} times: ${from}`);
    process.exit(1);
  }
  code = code.replace(from, () => to);
}
// A new file, not a write into the package store's.
fs.unlinkSync(file);
fs.writeFileSync(file, code);
console.log("list library hooked");
