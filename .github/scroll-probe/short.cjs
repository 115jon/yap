// Every run of a mid group on one line: from the jump's smooth write to 1000 ms after the rows changed, the scroll
// writes with their values, the asks for a scroll, virtua's scroll ends, and where the list then stands. Times are ms
// after the smooth write. Writes and asks are marked in both builds.
// usage: node short.cjs <run file>...
const fs = require("fs");
const KEPT =
  /^(scrollTo |scrollBy |set |ASK |END asked|REST$|LAND |notch|HOLD second ask)/;
for (const file of process.argv.slice(2))
  for (const block of fs
    .readFileSync(file, "utf8")
    .split(/^##### /m)
    .slice(1)) {
    const [head, ...rest] = block.split("\n");
    const lines = rest
      .map((line) => line.match(/^\s*(\d+) (.*)$/))
      .filter(Boolean)
      .map(([, t, text]) => ({ t: Number(t), text: text.trim() }));
    const name = `${file.split("/").pop()} ${head.split(" ")[0]}`;
    const click = lines.findIndex(({ text }) => text === "click");
    const write = lines.findIndex(
      ({ text }, i) => i > click && /^scrollTo \S+ smooth/.test(text),
    );
    if (click < 0 || write < 0) {
      console.log(`  SHORT ${name}: no smooth write after the click`);
      continue;
    }
    const zero = lines[write].t;
    const land = lines.find(
      ({ text }, i) => i > click && text.startsWith("LAND "),
    );
    const end = land ? land.t + 1000 : zero + 2000;
    const within = lines.slice(write).filter(({ t }) => t <= end);
    const events = within
      .filter(({ text }) => KEPT.test(text))
      .map(
        ({ t, text }) =>
          `${t - zero} ${text.split(" <- ")[0].replaceAll(/ \(st [^)]*\)/g, "")}`,
      );
    // The last frame at which the list had changed.
    const at = lines
      .filter(({ t, text }) => t <= end && text.startsWith("frame "))
      .at(-1);
    console.log(
      `  SHORT ${name}: ${events.join("; ")}${land ? "" : "; NEVER LANDED"} | ${land ? "1000 ms after the landing" : "2000 ms after the write"}: ${at ? at.text.slice(6).split(" rows")[0] : "no frame"}`,
    );
  }
