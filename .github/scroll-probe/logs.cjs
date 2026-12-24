// The logs of all wrong runs, and of two good runs of each kind of round with the HOLD lines (BADONLY=1: none). From just before the click.
const fs = require("fs");
const runs = process.argv.slice(2).flatMap((file) =>
  fs
    .readFileSync(file, "utf8")
    .split(/^##### /m)
    .slice(1)
    .map((block) => {
      const [head, ...lines] = block.split("\n");
      const click = lines.findIndex((line) => / click$/.test(line));
      return {
        head: `${file.split("/").pop()} ${head}`,
        bad: head.startsWith("BAD"),
        lines: lines
          .slice(Math.max(0, click - 3))
          .filter((line) => /^\d+ /.test(line)),
      };
    }),
);
const good = runs.filter(
  (run) =>
    !run.bad &&
    /after (120|400)/.test(run.head) &&
    run.lines.some((line) => line.includes("HOLD")),
);
const kind = (run) => run.head.split(" ")[0].replace(/-?\d*\.txt$/, "");
const two = good.filter(
  (run, i) =>
    good.slice(0, i).filter((one) => kind(one) === kind(run)).length < 2,
);
// ONE=1: only the first run, whatever it is.
for (const run of process.env.ONE
  ? runs.slice(0, 1)
  : [...runs.filter((one) => one.bad), ...(process.env.BADONLY ? [] : two)]) {
  console.log(`LOG ${run.head}`);
  for (const line of run.lines.slice(0, 260))
    console.log(
      `  ${line.replaceAll(/\/[^ ]*\//g, "").slice(0, process.env.LONG ? 900 : 260)}`,
    );
}
