// One line per round file: bad/runs and, where the run logs are there, the median click -> smooth write by delay.
const fs = require("fs");
for (const f of process.argv.slice(2)) {
  const s = fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
  const count = (re) => (s.match(re) || []).length;
  const ms = {};
  for (const block of s.split(/^##### /m).slice(1)) {
    const [head, ...lines] = block.split("\n");
    const at = lines.map((l) => ({
      t: Number(l.split(" ")[0]),
      x: l.slice(l.indexOf(" ") + 1),
    }));
    const click = at.find((e) => e.x === "click");
    const write =
      click &&
      at.find((e) => e.t >= click.t && /^scrollTo \S+ smooth/.test(e.x));
    if (write)
      (ms[head.match(/after (\d+)/)?.[1]] ??= []).push(write.t - click.t);
  }
  const by = Object.entries(ms).map(
    ([d, a]) => `${d}: ${a.sort((x, y) => x - y)[a.length >> 1]}`,
  );
  console.log(
    `${f.split("/").pop().slice(0, -4)}: bad ${count(/^ {2}done BAD /gm)}/${count(/^ {2}run /gm)}${by.length ? `, click->smooth median ms by delay ${by.join(", ")}` : ""}`,
  );
}
