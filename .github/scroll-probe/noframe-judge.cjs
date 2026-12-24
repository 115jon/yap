// Sums up the `noframe` lines of list-returns.mjs: per case, the tries that were in the state, and where they landed.
// usage: node noframe-judge.cjs <lines> <engine> <case,case,...> <tries>
// Exit 1 where a case is short of tries. It says nothing about the list being right or wrong by its exit.
const fs = require("fs");
const [file, engine, cases, wanted] = process.argv.slice(2);

const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
const tries = new Map();
for (const line of lines) {
  const m = line.match(/^TRY .*? (\S+) (\d+) (blocked|forced|control): (.*)$/);
  if (!m) continue;
  const [, name, i, kind, rest] = m;
  const field = (key) => rest.match(new RegExp(`(?:^| )${key} (\\S+)`))?.[1];
  const side = kind === "control" ? "control" : "test";
  tries.set(`${name} ${i} ${side}`, {
    error: field("error") !== undefined,
    off: field("off"),
    heard: field("heard"),
    drawn: field("drawn"),
    shifted: Number(field("shifted")),
    armed: field("armed"),
    rested: field("rested"),
  });
}

// A row that is not on the page at all landed further off than any distance.
const far = (t) => t.off === "gone" || Math.abs(Number(t.off)) > 50;
let short = false;
for (const name of cases.split(",")) {
  if (
    name === "hidden" &&
    lines.some((line) => /^HIDDEN .*: left out/.test(line))
  ) {
    console.log(`SUMMARY ${engine} ${name}: left out`);
    continue;
  }
  const pairs = [];
  for (let i = 1; i <= Number(wanted); i++) {
    const test = tries.get(`${name} ${i} test`);
    const control = tries.get(`${name} ${i} control`);
    if (test && control && !test.error && !control.error)
      pairs.push({ test, control });
  }
  if (pairs.length < Number(wanted)) short = true;
  // A control that does not land right leaves its try saying nothing.
  const sound = pairs.filter(
    ({ test, control }) =>
      !far(control) && control.rested === "yes" && test.rested === "yes",
  );
  // In the state: the change moved the list, virtua had heard no scroll event of it as it wrote, the row never drawn.
  const inState = ({ test }) =>
    test.heard === "no" && test.drawn === "no" && test.shifted !== 0;
  const met = sound.filter(inState);
  const offs = (side) => pairs.map((p) => p[side].off).join(",") || "-";
  console.log(
    `SUMMARY ${engine} ${name}: tries ${pairs.length}/${wanted}, control right ${sound.length}, state met ${met.length}, of those off > 50 px ${met.filter((p) => far(p.test)).length}; off > 50 px without the state ${sound.filter((p) => !inState(p) && far(p.test)).length}; fallback armed ${pairs.filter((p) => p.test.armed === "yes").length}; off ${offs("test")}; control off ${offs("control")}`,
  );
}
process.exit(short ? 1 : 0);
