// Judges every wrong run of the change by its own log, one line each. KNOWN: the jump's first scroll was asked for
// only after the delete, virtua never started one after the last ask, and the page's own wait ended the jump, not
// the reader. Anything else, a missing log too, is OTHER.
const fs = require("fs");
for (const file of process.argv.slice(2))
  for (const block of fs
    .readFileSync(file, "utf8")
    .split(/^##### /m)
    .slice(1)) {
    const [head, ...rest] = block.split("\n");
    if (!head.startsWith("BAD")) continue;
    const all = rest
      .filter((line) => /^\s*\d+ /.test(line))
      .map((line) => line.trim().replace(/^\d+ /, ""));
    const lines = all.slice(all.indexOf("click") + 1);
    const at = (test) => lines.findIndex((line) => test.test(line));
    const removed = at(/^delete h-/);
    const first = at(/^ASK /);
    const last = lines.findLastIndex((line) => /^ASK /.test(line));
    const after = lines.slice(last);
    const end = after.findIndex((line) =>
      /^HOLD settle: .* jump \S+ smooth aimed /.test(line),
    );
    const why = [
      [all.includes("click") && removed >= 0 && first >= 0, "no full log"],
      [/NEVER MOVED/.test(head), "it moved"],
      [first > removed, "the first ask came before the delete"],
      [
        !after.some((line) => /^scroll(To|By) \S+ smooth/.test(line)),
        "a smooth scroll started",
      ],
      [end >= 0, "not ended by the wait"],
      [
        !lines.some((line) =>
          /^HOLD (look: READER|(stopJump|input): .* jump h-)/.test(line),
        ),
        "ended as the reader's",
      ],
    ].filter(([right]) => !right);
    // What the page's own second ask did, and when virtua first wrote for measured rows after the first ask.
    const times = rest
      .map((line) => line.match(/^\s*(\d+) (.*)$/))
      .filter(Boolean)
      .map(([, t, text]) => ({ t: Number(t), text }));
    const ask = times.find(({ text }) => /^ASK /.test(text));
    const since = (test) => {
      const found =
        ask && times.find(({ t, text }) => t >= ask.t && test.test(text));
      return found ? `${found.t - ask.t} ms after the first ask` : "never";
    };
    const more = `second ask ${since(/^HOLD second ask/)}, rows measured ${since(/^scroll(To|By) \S+ instant <- (?!halt)/)}`;
    console.log(
      `  ${why.length ? "OTHER" : "KNOWN"} ${file.split("/").pop()}: ${why.length ? why.map(([, text]) => text).join(", ") : "first ask after the delete, never started, ended by the wait"}; ${more}`,
    );
  }
