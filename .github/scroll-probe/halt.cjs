// What a jump's list did between the halt a removal makes and the new smooth scroll, one line per run.
// The place it should have is the halt's, moved by every scripted write since. "ran on": it was seen more than 20 px
// from there in the glide's direction, in a scroll event or a frame, before the new smooth write or 1000 ms.
// "came back": after that it was seen within 3 px of it again. "far": the farthest it was seen from there.
const fs = require("fs");
const FAR = 20;
const NEAR = 3;
const read = (file) =>
  fs
    .readFileSync(file, "utf8")
    .split(/^##### /m)
    .slice(1)
    .map((block) => {
      const [head, ...lines] = block.split("\n");
      const run = {
        kind: file
          .split("/")
          .pop()
          .replace(/^r-change-/, "")
          .replace(/(-\d+)?\.txt$/, ""),
        bad: head.startsWith("BAD"),
        head,
        lines: lines.filter((line) => /^\d+ /.test(line)),
        checks: [],
      };
      let halt;
      let place = 0;
      let seen = 0;
      let known = Number.NaN;
      for (const line of run.lines) {
        const t = Number(line.split(" ")[0]);
        const x = line.slice(line.indexOf(" ") + 1);
        let m;
        if (halt === undefined) {
          if ((m = x.match(/^HOLD halt: known ([\d.]+)/))) {
            halt = t;
            known = Number(m[1]);
            place = Number.NaN;
          }
          continue;
        }
        if ((m = x.match(/^HOLD halt done: (.*)$/))) run.checks.push(m[1]);
        if (t - halt > 1000 || /^scrollTo \S+ smooth/.test(x)) {
          run.smooth ??= / smooth/.test(x) ? t - halt : undefined;
          break;
        }
        if ((m = x.match(/^(?:scrollTo|set) (-?[\d.]+)/))) {
          const to = Number(m[1]);
          // A write to where the list just is asks for no other place.
          if (Number.isNaN(place)) {
            run.at = to;
            place = to;
            seen = to;
          } else if (Math.abs(to - seen) > NEAR || Math.abs(to - place) <= NEAR)
            place = to;
        } else if ((m = x.match(/^scrollBy (-?[\d.]+)/))) place += Number(m[1]);
        else if (
          (m = x.match(
            /^(?:scroll event|frame) st (-?[\d.]+) (?:sh \d+ )?short (-?\d+)/,
          ))
        ) {
          seen = Number(m[1]);
          const off = seen - Math.min(place, seen + Number(m[2]));
          if (Number.isNaN(off)) continue;
          run.far = Math.max(run.far ?? 0, Math.abs(off));
          if (off < -FAR) run.ran ??= t - halt;
          else if (run.ran !== undefined && Math.abs(off) <= NEAR)
            run.back ??= t - halt;
          if (run.first === undefined)
            run.first = Number(m[2]) <= 1 ? "at the end" : "not at the end";
        }
      }
      run.halted = halt !== undefined;
      run.known = known;
      return run;
    });
const runs = process.argv.slice(2).flatMap(read);
const ms = (value) => (value === undefined ? "no" : `${value} ms`);
for (const run of runs) {
  // The removal pulled the list up to its new end: the place had changed before the halt wrote.
  run.clamped =
    run.halted && run.first === "at the end" && run.at < run.known - 1;
  console.log(
    `  ${run.kind}: ${run.bad ? "BAD" : "ok"}, ${run.halted ? `halt at ${run.at} (known ${run.known}${run.clamped ? ", CLAMPED" : ""}), ran on ${ms(run.ran)}, came back ${ms(run.back)}, far ${Math.round(run.far ?? -1)} px, new smooth ${ms(run.smooth)}` : "NO HALT"}${run.checks.length ? ` | ${run.checks.join(" | ")}` : ""}`,
  );
}
for (const kind of [...new Set(runs.map((run) => run.kind))]) {
  const all = runs.filter((run) => run.kind === kind);
  const free = all.filter((run) => run.halted && !run.clamped);
  const count = (list, test) => list.filter(test).length;
  const ran = (run) => run.ran !== undefined;
  console.log(
    `RESULT halt ${kind}: runs ${all.length}, bad ${count(all, (run) => run.bad)}, no halt ${count(all, (run) => !run.halted)}, clamped ${count(all, (run) => run.clamped)} (ran on ${count(all, (run) => run.clamped && ran(run))}); not clamped ${free.length}: ran on ${count(free, ran)}, came back ${count(free, (run) => run.back !== undefined)}, far at most ${Math.round(Math.max(-1, ...free.map((run) => run.far ?? -1)))} px; checks failed ${count(all, (run) => run.checks.some((check) => check.includes("NOT")))}`,
  );
}
// The first runs of a variant whose glide ran on after all.
for (const run of runs
  .filter(
    (one) => !one.kind.includes("now") && one.ran !== undefined && !one.bad,
  )
  .slice(0, 3)) {
  console.log(`LOG ${run.kind} ran on: ${run.head}`);
  for (const line of run.lines.slice(0, 260))
    console.log(`  ${line.replaceAll(/\/[^ ]*\//g, "").slice(0, 260)}`);
}
