// Judges the `returns` lines of list-returns.mjs: released beside the change.
// usage: node saved-judge.cjs <released lines> <change lines> <engine> <scale> <case,case,...>
// Exit 0 all right, 1 something void, 6 something wrong.
const fs = require("fs");
const [releasedFile, changeFile, engine, scale, cases] = process.argv.slice(2);

const LATE = ["endpic", "endnew"];
const read = (file) => {
  const lines = new Map();
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^POINT .*? returns (\S+): (.*)$/);
    if (!m) continue;
    const [, what, rest] = m;
    const field = (name) =>
      rest.match(new RegExp(`(?:^| )${name} (\\S+)`))?.[1];
    const list = (name) => field(name)?.split(",") ?? [];
    const y = list("y");
    const before = list("before");
    if (/(^| )error /.test(rest) || !y.length || y.length !== before.length) {
      lines.set(what, {
        error: rest.replace(/^.*?error /, "").slice(0, 100),
        crash: rest.includes("[CRASH"),
      });
      continue;
    }
    const stored = list("stored");
    const kept = field("kept") === "true";
    const asked = Number(field("asked"));
    const visits = y.map((v, i) => ({
      moved:
        v === "gone" || before[i] === "gone"
          ? "gone"
          : Math.round((Number(v) - Number(before[i])) * 100) / 100,
      stored: stored[i],
      wanted: field("wanted"),
      grown: list("grown")[i],
      fetched: Number(list("fetched")[i]),
      pics: Number(list("pics")[i]),
      grew: list("grew")[i],
      view: list("view")[i],
      newer: list("newer")[i],
    }));
    lines.set(what, { visits, kept, asked });
  }
  return lines;
};

const released = read(releasedFile);
const change = read(changeFile);
const far = (moved, limit) => moved === "gone" || Math.abs(moved) > limit;

/** Why this visit shows nothing, or null. */
const nothing = (what, v) => {
  if (!(v.fetched >= 1)) return "the saved place was not fetched";
  if (v.pics !== 2) return "the pictures were not both asked for";
  if (!v.grew?.split("/").every((d) => Number(d) > 10))
    return `rows h-024/h-026 did not grow (${v.grew})`;
  if (v.view !== "yes")
    return "the grown rows were not above the saved row and in the view";
  if (what === "endnew" && !v.newer?.startsWith("yes"))
    return "the newer page was not below before the release";
  return null;
};

const late = (what, mine, theirs) => {
  const wrong = mine.visits.flatMap((v, i) =>
    far(v.moved, 1) || v.stored !== v.wanted
      ? [`visit ${i + 1} moved ${v.moved}, stored ${v.stored}`]
      : [],
  );
  if (wrong.length) return ["wrong", wrong.join("; ")];
  if (mine.visits.length !== 5 || theirs.visits.length !== 5)
    return ["void", "not five visits"];
  const empty = mine.visits.flatMap((v, i) => {
    const why = nothing(what, v);
    return why ? [`visit ${i + 1}: ${why}`] : [];
  });
  if (empty.length) return ["void", empty.join("; ")];
  // Released is the control: in a visit that shows something, it must move.
  if (!theirs.visits.some((v) => !nothing(what, v) && far(v.moved, 50)))
    return ["void", "released did not move more than 50 px"];
  return ["right", "5 of 5 visits"];
};

// The controls, by the rules `list2.sh returns` has.
const control = (what, mine, theirs) => {
  const moved = mine.visits.map((v) => v.moved);
  if (/^(older|end)(-self)?$/.test(what) && mine.asked === 0)
    return ["wrong", "nothing was asked for"];
  if (!mine.kept) return ["wrong", "the stored place was not kept"];
  if (moved.includes("gone")) return ["wrong", "the saved row went"];
  if (what !== "end")
    return moved.some((v) => Math.abs(v) > 1)
      ? ["wrong", `moved ${moved.join(",")}`]
      : ["right", `${moved.length} visit(s) within 1 px`];
  const old = theirs.visits.map((v) => v.moved);
  if (old.includes("gone") || Math.max(...old) - Math.min(...old) > 1)
    return ["void", `released gives nothing to compare with: ${old.join(",")}`];
  const to = old[0];
  return moved.some(
    (v) =>
      Math.abs(v) > 1 &&
      (Math.sign(v) !== Math.sign(to) || Math.abs(v) > Math.abs(to) + 1),
  )
    ? ["wrong", `moved ${moved.join(",")}, released ${old.join(",")}`]
    : ["right", "no worse than released"];
};

let code = 0;
for (const what of cases.split(",")) {
  const name = `${engine} x${scale} ${what}`;
  const mine = change.get(what);
  const theirs = released.get(what);
  const show = (v) => (v === undefined ? "-" : v);
  const count = Math.max(
    mine?.visits?.length ?? 0,
    theirs?.visits?.length ?? 0,
  );
  for (let i = 0; i < count; i++) {
    const a = theirs?.visits?.[i] ?? {};
    const b = mine?.visits?.[i] ?? {};
    const detail = (v) =>
      LATE.includes(what)
        ? `grew ${show(v.grew)}, above and in view ${show(v.view)}${what === "endnew" ? `, newer below ${show(v.newer)}` : ""}`
        : `grown ${show(v.grown)}`;
    console.log(
      `VISIT ${name} ${i + 1}: moved released ${show(a.moved)} change ${show(b.moved)}; stored released ${show(a.stored)} change ${show(b.stored)}; change ${detail(b)}; released ${detail(a)}`,
    );
  }
  let verdict;
  if (!mine) verdict = ["void", "no line from the change build"];
  else if (mine.crash) verdict = ["void", `crash: ${mine.error}`];
  else if (!theirs) verdict = ["void", "no line from the released build"];
  else if (theirs.error)
    verdict = [
      "void",
      `${theirs.crash ? "crash" : "error"} on released: ${theirs.error}`,
    ];
  else if (mine.error)
    verdict = ["wrong", `error on the change only: ${mine.error}`];
  else verdict = (LATE.includes(what) ? late : control)(what, mine, theirs);
  console.log(`VERDICT ${name}: ${verdict[0]}: ${verdict[1]}`);
  if (verdict[0] === "wrong") code = 6;
  else if (verdict[0] === "void" && !code) code = 1;
}
process.exit(code);
