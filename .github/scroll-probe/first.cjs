// Per build: how long after the click the smooth scroll was written and the reader first saw the list leave the end.
// usage: node first.cjs <build> <run file>...
const fs = require("fs");
const [build, ...files] = process.argv.slice(2);
const wrote = [];
const moved = [];
let runs = 0;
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
    const write = lines.find(({ text }) => /^scrollTo \S+ smooth/.test(text));
    const move = lines.find(
      ({ text }) =>
        text.startsWith("frame ") &&
        Number(text.match(/short (-?\d+)/)?.[1]) > 20,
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
  `RESULT times ${build}: smooth scroll written ${say(wrote)}; first movement seen ${say(moved)}`,
);
