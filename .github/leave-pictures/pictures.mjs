// usage: node pictures.mjs <before|after> <out dir>   (dev server on 127.0.0.1:$PORT)
// Takes the pictures and asks the browser what is at the centre of every call
// control. Exit 6: "after" left a control covered. Exit 1: a case did not run.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const [side, out] = process.argv.slice(2);
const base = `http://127.0.0.1:${process.env.PORT || 5241}/ui-fixtures`;
const CARD = '[data-floating-surface="listen-together"]';
const sizes = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1366x768", width: 1366, height: 768 },
  { name: "phone-390x844", width: 390, height: 844, phone: true },
];
const cases = [];
for (const size of sizes) {
  cases.push(
    { size, surface: "voice", card: "playing" },
    { size, surface: "voice", card: "paused" },
    { size, surface: "voice", card: "playing", saved: { minimized: true } },
    {
      size,
      surface: "voice",
      card: "playing",
      saved: { corner: "bottom-left" },
    },
    { size, surface: "dm-call-active", card: "playing" },
  );
}
// Parked clear of Leave in a wide window, which then gets smaller.
cases.push({
  size: sizes[0],
  from: { width: 1440, height: 900 },
  surface: "voice",
  card: "playing",
});

async function settle(page) {
  let last = "";
  let same = 0;
  for (let i = 0; i < 80 && same < 4; i++) {
    await page.waitForTimeout(250);
    const now = await page.evaluate(
      (card) =>
        JSON.stringify(
          [card, "[data-voice-dock]"].map((q) =>
            document.querySelector(q)?.getBoundingClientRect(),
          ),
        ),
      CARD,
    );
    same = now === last ? same + 1 : 0;
    last = now;
  }
  if (same < 4) throw new Error("the page did not settle");
}

/** What a press at the centre of each visible call control would land on. */
const probe = (page) =>
  page.evaluate((card) => {
    const at = document.querySelector(card).getBoundingClientRect();
    const controls = document.querySelectorAll(
      '[data-voice-dock] button, [data-call-strip] button, button[aria-label="Mute"], button[aria-label="Unmute"], button[aria-label="Deafen"], button[aria-label="Undeafen"]',
    );
    const rows = [];
    for (const button of controls) {
      const r = button.getBoundingClientRect();
      if (!r.width || !r.height || button.closest("[inert]")) continue;
      const hit = document.elementFromPoint(
        r.x + r.width / 2,
        r.y + r.height / 2,
      );
      const x = Math.min(r.right, at.right) - Math.max(r.left, at.left);
      const y = Math.min(r.bottom, at.bottom) - Math.max(r.top, at.top);
      rows.push({
        name: button.getAttribute("aria-label") || button.textContent.trim(),
        where: button.closest("[data-voice-dock]")
          ? "dock"
          : button.closest("[data-call-strip]")
            ? "strip"
            : "account row",
        reached: button.contains(hit),
        under: x > 0 && y > 0 ? Math.round(x * y) : 0,
      });
    }
    const box = [at.x, at.y, at.width, at.height].map(Math.round);
    return { box, rows };
  }, CARD);

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
let covered = 0;
let broken = 0;
for (const c of cases) {
  const kept = c.saved
    ? c.saved.minimized
      ? "-minimised"
      : `-kept-${c.saved.corner}`
    : "";
  const name = `${c.size.name}-${c.surface}-${c.card}${kept}${c.from ? "-resized" : ""}`;
  const context = await browser.newContext({
    viewport: c.from ?? { width: c.size.width, height: c.size.height },
    hasTouch: !!c.size.phone,
    isMobile: !!c.size.phone,
    reducedMotion: "reduce",
  });
  try {
    // The local page only, and another name for the fixture's signed-in user.
    await context.route(/^/, (route) =>
      /^(http|ws):\/\/127\.0\.0\.1:|^(data|blob):/.test(route.request().url())
        ? route.fallback()
        : route.abort(),
    );
    let renamed = null;
    await context.route(/\/dev\/UiFixtures\.tsx/, async (route) => {
      const response = await route.fetch();
      let body = await response.text();
      const own =
        /id: "u-me",\s*username: "(\w+)",\s*display_name: "(\w+)"/.exec(body);
      if (!own) return route.abort();
      renamed = own.slice(1);
      for (const word of renamed)
        body = body.replaceAll(
          new RegExp(`\\b${word}\\b`, "g"),
          /^[A-Z]/.test(word) ? "Robin" : "robin",
        );
      await route.fulfill({ response, body });
    });
    if (c.saved) {
      await context.addInitScript(
        (prefs) =>
          localStorage.setItem("rm:floating:v1:listen-together", prefs),
        JSON.stringify({
          corner: "bottom-right",
          minimized: false,
          ...c.saved,
        }),
      );
    }
    const page = await context.newPage();
    await page.goto(`${base}?surface=${c.surface}&theme=dark&card=${c.card}`);
    await page.locator(CARD).waitFor({ timeout: 60_000 });
    await page.locator("[data-voice-dock]").first().waitFor();
    await settle(page);
    if (c.from) {
      await page.setViewportSize({
        width: c.size.width,
        height: c.size.height,
      });
      await settle(page);
    }
    const words = await page.locator("body").innerText();
    if (!renamed || new RegExp(`\\b(${renamed.join("|")})\\b`, "i").test(words))
      throw new Error("the fixture's own name is on screen");
    const { box, rows } = await probe(page);
    await page.screenshot({ path: `${out}/${side}-${name}.png` });
    const bad = rows.filter((row) => !row.reached || row.under);
    covered += bad.length;
    const leave = rows.filter((row) => row.name === "Leave call");
    if (!leave.length) throw new Error("no Leave button found");
    console.log(
      `${side} ${name}: card ${box[2]}x${box[3]} at ${box[0]},${box[1]}; ` +
        `Leave ${leave.every((row) => row.reached) ? "reached" : "NOT REACHED"}; ` +
        `${rows.length} controls, covered ${bad.length}` +
        bad
          .map(
            (row) =>
              ` | ${row.where} "${row.name}" centre ${row.reached ? "ok" : "MISSED"}, ${row.under}px2 under the card`,
          )
          .join(""),
    );
  } catch (error) {
    broken += 1;
    console.log(
      `${side} ${name}: DID NOT RUN: ${error.message.split("\n")[0]}`,
    );
  } finally {
    await context.close();
  }
}
await browser.close();
console.log(
  `${side}: ${cases.length} cases, ${broken} did not run, ${covered} covered controls`,
);
process.exit(broken ? 1 : side === "after" && covered ? 6 : 0);
