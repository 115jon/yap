// usage: node pictures.mjs <before|after> <out dir>   (dev server on 127.0.0.1:$PORT)
// ONLY=<regular expression> runs the cases whose name matches. WARM=1 loads one
// case per browser and page, to warm the server up.
// Takes the pictures and asks the browser what is at the centre of every call
// control. Exit 6: "after" left a control covered. Exit 1: a case did not run.
import { mkdirSync } from "node:fs";
import { chromium, firefox } from "playwright-core";

const [side, out] = process.argv.slice(2);
const base = `http://127.0.0.1:${process.env.PORT || 5241}/ui-fixtures`;
// The floating players: Now playing (the "card"), the soundboard's and your
// own stream's preview.
const PLAYERS = {
  card: "listen-together",
  soundboard: "soundboard",
  preview: "stream-preview-0",
};
const selectorOf = (player) => `[data-floating-surface="${PLAYERS[player]}"]`;
const sizes = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1366x768", width: 1366, height: 768 },
  { name: "phone-390x844", width: 390, height: 844, phone: true },
];
// The DM call's forms: audio only (inline, and with a player kept in a top
// corner), with a shared screen, expanded over the window, and chat hidden.
const forms = [
  { surface: "voice", card: "playing" },
  { surface: "voice", card: "paused" },
  { surface: "voice", card: "playing", saved: { minimized: true } },
  { surface: "voice", card: "playing", saved: { corner: "bottom-left" } },
  { surface: "dm-call-active", card: "playing" },
  {
    surface: "dm-call-active",
    card: "playing",
    saved: { corner: "top-right" },
  },
  { surface: "dm-call-video", card: "playing" },
  {
    surface: "dm-call-video",
    card: "playing",
    press: "Expand call",
    region: "expanded",
  },
  {
    surface: "dm-call-video",
    card: "playing",
    press: "Hide chat",
    region: "chat-hidden",
  },
  // The soundboard's player: where it starts (top right), kept on the dock's
  // side, and over the DM call.
  { surface: "voice", player: "soundboard" },
  {
    surface: "voice",
    player: "soundboard",
    saved: { corner: "bottom-right" },
  },
  {
    surface: "voice",
    player: "soundboard",
    saved: { corner: "bottom-right", minimized: true },
  },
  { surface: "dm-call-active", player: "soundboard" },
  // The stream preview is only on screen while the call's stage is not, so the
  // call controls beside it are the docked strip's, under a text channel. A
  // phone shows none there.
  {
    surface: "fl-stream",
    where: "text-channel",
    player: "preview",
    anchor: "[data-call-strip]",
    desktop: true,
  },
  {
    surface: "fl-stream",
    where: "text-channel",
    player: "preview",
    anchor: "[data-call-strip]",
    desktop: true,
    saved: { corner: "bottom-left", minimized: true },
  },
];
let cases = [];
for (const engine of ["chromium", "firefox"]) {
  for (const size of sizes) {
    if (engine === "firefox" && size.name === "1366x768") continue;
    cases.push(
      ...forms
        .filter((form) => !(form.desktop && size.phone))
        .map((form) => ({ engine, size, ...form })),
    );
  }
  // Parked clear of Leave in a wide window, which then gets smaller.
  cases.push({
    engine,
    size: sizes[0],
    from: { width: 1440, height: 900 },
    surface: "voice",
    card: "playing",
  });
}

function nameOf(c) {
  const kept =
    (c.saved?.minimized ? "-minimised" : "") +
    (c.saved?.corner ? `-kept-${c.saved.corner}` : "");
  return (
    (c.engine === "firefox" ? "firefox-" : "") +
    `${c.size.name}-${c.where ?? c.surface}-${c.card ?? c.player}${kept}` +
    (c.region ? `-${c.region}` : "") +
    (c.from ? "-resized" : "")
  );
}
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
if (only) cases = cases.filter((c) => only.test(nameOf(c)));
if (process.env.WARM) {
  const seen = new Set();
  cases = cases.filter((c) => {
    const key = `${c.engine} ${c.surface}`;
    return !seen.has(key) && seen.add(key);
  });
}
if (!cases.length) {
  console.log(`${side}: no case matches ONLY=${process.env.ONLY}`);
  process.exit(1);
}

/** Presses a key of the dock, or its row under "More controls" on a phone.
 * The event goes straight to the button: whether it can be reached is what the
 * probe asks afterwards, not what gets the page into the form. */
async function press(page, label) {
  const dock = page.locator("[data-voice-dock]").first();
  const key = dock.getByRole("button", { name: label, exact: true });
  if (await key.isVisible()) return key.dispatchEvent("click");
  await dock
    .getByRole("button", { name: "More controls" })
    .dispatchEvent("click");
  await page
    .getByRole("button", { name: label, exact: true })
    .last()
    .dispatchEvent("click");
  await page.getByRole("dialog").first().waitFor({ state: "hidden" });
}

async function settle(page, selectors) {
  let last = "";
  let same = 0;
  for (let i = 0; i < 80 && same < 4; i++) {
    await page.waitForTimeout(250);
    const now = await page.evaluate(
      (all) =>
        JSON.stringify(
          all.map((q) => document.querySelector(q)?.getBoundingClientRect()),
        ),
      selectors,
    );
    same = now === last ? same + 1 : 0;
    last = now;
  }
  if (same < 4) throw new Error("the page did not settle");
}

/** What a press at the centre of each visible call control would land on. */
const probe = (page, selector) =>
  page.evaluate((selector) => {
    const player = document.querySelector(selector);
    const at = player.getBoundingClientRect();
    // An expanded call lies over everything else: only its controls count.
    const expanded = document.querySelector('[data-call-region="expanded"]');
    const controls = document.querySelectorAll(
      '[data-voice-dock] button, [data-call-strip] button, button[aria-label="Mute"], button[aria-label="Unmute"], button[aria-label="Deafen"], button[aria-label="Undeafen"]',
    );
    const rows = [];
    for (const button of controls) {
      const r = button.getBoundingClientRect();
      if (!r.width || !r.height || button.closest("[inert]")) continue;
      if (expanded && !expanded.contains(button)) continue;
      const hit = document.elementFromPoint(
        r.x + r.width / 2,
        r.y + r.height / 2,
      );
      const left = Math.max(r.left, at.left);
      const right = Math.min(r.right, at.right);
      const top = Math.max(r.top, at.top);
      const bottom = Math.min(r.bottom, at.bottom);
      // Shared area counts only where the player is the one on top.
      const over =
        right > left &&
        bottom > top &&
        player.contains(
          document.elementFromPoint((left + right) / 2, (top + bottom) / 2),
        );
      rows.push({
        name: button.getAttribute("aria-label") || button.textContent.trim(),
        where: button.closest("[data-voice-dock]")
          ? "dock"
          : button.closest("[data-call-strip]")
            ? "strip"
            : "account row",
        reached: button.contains(hit),
        under: over ? Math.round((right - left) * (bottom - top)) : 0,
      });
    }
    const box = [at.x, at.y, at.width, at.height].map(Math.round);
    return { box, rows };
  }, selector);

mkdirSync(out, { recursive: true });
const engines = { chromium, firefox };
const browsers = {};
let covered = 0;
let broken = 0;
for (const c of cases) {
  const name = nameOf(c);
  browsers[c.engine] ??= await engines[c.engine].launch();
  // Firefox has no mobile emulation: the narrow window alone is the phone.
  const phone = !!c.size.phone && c.engine === "chromium";
  const context = await browsers[c.engine].newContext({
    viewport: c.from ?? { width: c.size.width, height: c.size.height },
    ...(phone && { hasTouch: true, isMobile: true }),
    reducedMotion: "reduce",
  });
  let page;
  const errors = [];
  const player = c.player ?? "card";
  const selector = selectorOf(player);
  const anchor = c.anchor ?? "[data-voice-dock]";
  const shown = [selector, anchor];
  const query =
    `?surface=${c.surface}&theme=dark` +
    (c.card ? `&card=${c.card}` : "") +
    (player === "soundboard" ? "&player=soundboard" : "") +
    (player === "preview" ? "&call=1" : "");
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
    // The stream preview's fixture spells the name out once more.
    await context.route(/\/dev\/floating-fixtures\.tsx/, async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      const shown = /displayName: "\w+"/g;
      if (!shown.test(body)) return route.abort();
      await route.fulfill({
        response,
        body: body.replaceAll(shown, 'displayName: "Robin"'),
      });
    });
    if (c.saved) {
      await context.addInitScript(
        ([key, prefs]) => localStorage.setItem(key, prefs),
        [
          `rm:floating:v1:${PLAYERS[player]}`,
          JSON.stringify({
            corner: "bottom-right",
            minimized: false,
            ...c.saved,
          }),
        ],
      );
    }
    page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message.split("\n")[0]));
    await page.goto(base + query);
    await page.locator(selector).waitFor({ timeout: 60_000 });
    await page.locator(anchor).first().waitFor();
    await settle(page, shown);
    if (c.press) {
      await press(page, c.press);
      await page.locator(`[data-call-region="${c.region}"]`).waitFor();
      await settle(page, shown);
    }
    if (c.from) {
      await page.setViewportSize({
        width: c.size.width,
        height: c.size.height,
      });
      await settle(page, shown);
    }
    const words = await page.locator("body").innerText();
    if (!renamed || new RegExp(`\\b(${renamed.join("|")})\\b`, "i").test(words))
      throw new Error("the fixture's own name is on screen");
    const { box, rows } = await probe(page, selector);
    await page.screenshot({ path: `${out}/${side}-${name}.png` });
    const bad = rows.filter((row) => !row.reached || row.under);
    covered += bad.length;
    const leave = rows.filter((row) => row.name === "Leave call");
    if (!leave.length) throw new Error("no Leave button found");
    console.log(
      `${side} ${name}: ${player} ${box[2]}x${box[3]} at ${box[0]},${box[1]}; ` +
        `Leave ${leave.every((row) => row.reached) ? "reached" : "NOT REACHED"}; ` +
        `${rows.length} controls, covered ${bad.length}` +
        bad
          .map(
            (row) =>
              ` | ${row.where} "${row.name}" centre ${row.reached ? "ok" : "MISSED"}, ${row.under}px2 under the ${player}`,
          )
          .join(""),
    );
  } catch (error) {
    broken += 1;
    console.log(
      `${side} ${name}: DID NOT RUN: ${error.message.split("\n")[0]}`,
    );
    // What the page showed instead, so a second failure names its cause.
    const seen = await page
      ?.evaluate(
        (selector) =>
          JSON.stringify({
            player: !!document.querySelector(selector),
            docks: document.querySelectorAll("[data-voice-dock]").length,
            regions: [...document.querySelectorAll("[data-call-region]")].map(
              (region) => ({
                form: region.getAttribute("data-call-region"),
                buttons: [...region.querySelectorAll("button")].map(
                  (b) => b.getAttribute("aria-label") || b.textContent.trim(),
                ),
              }),
            ),
          }),
        selector,
      )
      .catch(() => "nothing: the page is gone");
    console.log(
      `${side} ${name}: seen ${seen}; page errors: ${errors.slice(0, 3).join(" / ") || "none"}`,
    );
    if (!error.message.includes("own name"))
      await page
        ?.screenshot({ path: `${out}/${side}-${name}-FAILED.png` })
        .catch(() => {});
  } finally {
    await context.close();
  }
}
for (const browser of Object.values(browsers)) await browser.close();
console.log(
  `${side}: ${cases.length} cases, ${broken} did not run, ${covered} covered controls`,
);
process.exit(broken ? 1 : side === "after" && covered ? 6 : 0);
