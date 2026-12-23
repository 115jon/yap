// The logs of all wrong runs, and of two good runs of delay 400 with the HOLD lines. From just before the click.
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
for (const run of [...runs.filter((one) => one.bad), ...good.slice(0, 2)]) {
  console.log(`LOG ${run.head}`);
  for (const line of run.lines.slice(0, 260))
    console.log(`  ${line.replaceAll(/\/[^ ]*\//g, "").slice(0, 260)}`);
}
