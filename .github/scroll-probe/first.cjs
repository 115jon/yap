// Per build: how long after the click the smooth scroll was written and the reader first saw the list leave the end.
// usage: node first.cjs <build> <run file>...
const fs = require("fs");
const [build, ...files] = process.argv.slice(2);
const wrote = [];
const moved = [];
let runs = 0;
let again = 0;
let logged = 0;
for (const file of files)
  for (const block of fs
    .readFileSync(file, "utf8")
    .split(/^##### /m)
    .slice(1)) {
    runs++;
    const all = block
      .split("\n")
      .slice(1)
      .map((line) => line.match(/^\s*(\d+) (.*)$/))
      .filter(Boolean)
      .map(([, t, text]) => ({ t: Number(t), text }));
    const from = all.findIndex(({ text }) => text === "click");
    if (from < 0) continue;
    const lines = all.slice(from);
    if (lines.some(({ text }) => text.startsWith("HOLD "))) logged++;
    const asks = lines.filter(({ text }) => text.startsWith("HOLD second ask"));
    if (asks.length > 1)
      console.log(`  MORE THAN ONE second ask: ${asks.length}`);
    if (asks.length) again++;
    const write = lines.find(({ text }) => /^scrollTo \S+ smooth/.test(text));
    const short = (text) => Number(text.match(/short (-?\d+)/)?.[1]);
    // B2 starts a little above the end.
    const start = short(
      all.find(({ text }) => text.startsWith("frame "))?.text ?? "",
    );
    const move = lines.find(
      ({ text }) => text.startsWith("frame ") && short(text) > start + 20,
    );
    if (write) wrote.push(write.t - lines[0].t);
    if (move) moved.push(move.t - lines[0].t);
  }
const say = (list) => {
  list.sort((a, b) => a - b);
  return list.length
    ? `${list.length}/${runs} runs, median ${list[list.length >> 1]}, longest ${list.at(-1)} ms`
    : `0/${runs} runs`;
};
console.log(
  `RESULT times ${build}: smooth scroll written ${say(wrote)}; first movement seen ${say(moved)}${logged ? `; second ask in ${again} of ${logged} logged runs` : ""}`,
);
