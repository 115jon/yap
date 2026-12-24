// The plain snap, to set beside the continuation: the hold without its one going on. CI only, a throwaway checkout.
// usage: node snap.cjs <list-hold.ts of a checkout with fix.patch>
const fs = require("fs");
const file = process.argv[2];
const code = fs.readFileSync(file, "utf8");
const from =
  "    const aim = this.aimOf(jump.options);\n    if (!aim || !jump.smooth || !jump.glided || jump.continued) return false;\n";
if (code.split(from).length !== 2) throw new Error("not found once");
fs.writeFileSync(
  file,
  code.replace(
    from,
    "    const aim = this.aimOf(jump.options);\n    if (aim || !aim) return false;\n",
  ),
);
