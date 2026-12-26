// usage: node pictures.mjs <before|after> <out dir>   (dev server on 127.0.0.1:$PORT)
// ONLY=<regular expression> runs the cases whose name matches. WARM=1 loads one
// case per browser and page, to warm the server up.
// Takes the pictures and asks the browser what is at the centre of every call
// control. Exit 6: "after" left a control covered, or a "keyboard", "appears" or
// "together" case placed a player wrongly. Exit 1: a case did not run.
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
  // The window a phone's keyboard leaves. It is a shortened window: no real
  // keyboard is involved.
  for (const surface of ["voice", "dm-call-active", "dm-call-video"]) {
    cases.push({
      engine,
      size: sizes[2],
      surface,
      card: "playing",
      keyboard: { width: 390, height: 500 },
    });
  }
  // Two players open in the same corner: the card and the soundboard's.
  for (const size of [sizes[0], sizes[2]]) {
    cases.push({
      engine,
      size,
      surface: "voice",
      card: "playing",
      saved: { corner: "bottom-right" },
      together: true,
    });
  }
  // Leave both players in their default corners on a short laptop screen.
  cases.push({
    engine,
    size: sizes[1],
    surface: "dm-call-active",
    card: "playing",
    together: true,
  });
  // The soundboard is tall enough to cross the DM video dock. The bubble
  // mounts second, after the soundboard has taken the top-right corner.
  cases.push({
    engine,
    size: { name: "1280x1000", width: 1280, height: 1000 },
    surface: "dm-call-video",
    card: "mixed",
    saved: { corner: "top-right" },
    together: true,
  });
  // Bubble first. A five-row panel cannot fit below the dock on a short screen.
  cases.push({
    engine,
    size: { name: "1280x720", width: 1280, height: 720 },
    surface: "dm-call-video",
    card: "reverse",
    saved: { corner: "top-right" },
    together: true,
  });
  // The stage's dock mounts while the card is up, then goes. The card kept top
  // right is clear of it and should not move at all.
  for (const size of [sizes[0], sizes[2]]) {
    for (const saved of [undefined, { corner: "top-right" }]) {
      cases.push({
        engine,
        size,
        surface: "voice",
        card: "playing",
        appears: true,
        ...(saved && { saved }),
      });
    }
  }
}

function nameOf(c) {
  const kept =
    (c.saved?.minimized ? "-minimised" : "") +
    (c.saved?.corner ? `-kept-${c.saved.corner}` : "");
  return (
    (c.engine === "firefox" ? "firefox-" : "") +
    `${c.size.name}-${c.where ?? c.surface}-${c.card ?? c.player}${kept}` +
    (c.region ? `-${c.region}` : "") +
    (c.from ? "-resized" : "") +
    (c.keyboard ? "-keyboard" : "") +
    (c.appears ? "-appears" : "") +
    (c.together ? "-together" : "")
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
        blocked: player.contains(hit),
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

/** Whether the player is inside the window, and what it takes of the composer. */
async function placement(page, selector) {
  const { width, height } = page.viewportSize();
  return page.evaluate(
    ([selector, width, height]) => {
      const at = document.querySelector(selector).getBoundingClientRect();
      const input = document.querySelector("[data-floating-avoid] textarea");
      const composer = input
        ?.closest("[data-floating-avoid]")
        .getBoundingClientRect();
      const span = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));
      return {
        inside:
          at.left >= 0 &&
          at.top >= 0 &&
          at.right <= width &&
          at.bottom <= height,
        composer: composer
          ? Math.round(
              span(at.left, at.right, composer.left, composer.right) *
                span(at.top, at.bottom, composer.top, composer.bottom),
            )
          : null,
        focused: !!input && document.activeElement === input,
      };
    },
    [selector, width, height],
  );
}

/**
 * Switches the stage's dock on or off and follows the player for 1.5 s, frame
 * by frame. "sent" counts new places it was given, "positions" the heights it
 * was drawn at on the way, "back" the times it changed direction.
 */
const follow = (page, selector, on) =>
  page.evaluate(
    ([selector, on]) =>
      new Promise((done) => {
        const player = document.querySelector(selector);
        const top = () => Math.round(player.getBoundingClientRect().y);
        const styles = [];
        const note = (batch) =>
          styles.push(...batch.map((record) => record.oldValue));
        const watch = new MutationObserver(note);
        watch.observe(player, {
          attributeFilter: ["style"],
          attributeOldValue: true,
        });
        const ys = [top()];
        const start = performance.now();
        const frame = () => {
          ys.push(top());
          if (performance.now() - start < 1500)
            return requestAnimationFrame(frame);
          note(watch.takeRecords());
          watch.disconnect();
          const places = [...styles, player.getAttribute("style")].map(
            (style) => /translate3d\([^,]+,[^,]+/.exec(style ?? "")?.[0],
          );
          let back = 0;
          let way = 0;
          for (let i = 1; i < ys.length; i++) {
            const step = Math.sign(ys[i] - ys[i - 1]);
            if (step && way && step !== way) back += 1;
            way = step || way;
          }
          done({
            sent: places.filter((place, i) => i && place !== places[i - 1])
              .length,
            positions: new Set(ys).size,
            first: ys[0],
            last: ys[ys.length - 1],
            back,
          });
        };
        window.dispatchEvent(new CustomEvent("fixture-bar", { detail: on }));
        requestAnimationFrame(frame);
      }),
    [selector, on],
  );
/** Both players' boxes, whether each is inside the window, and what they share. */
async function pairing(page, selectors) {
  const { width, height } = page.viewportSize();
  return page.evaluate(
    ([selectors, width, height]) => {
      const [a, b] = selectors.map((q) =>
        document.querySelector(q).getBoundingClientRect(),
      );
      const inside = (r) =>
        r.left >= 0 && r.top >= 0 && r.right <= width && r.bottom <= height;
      const span = (from, to, start, end) =>
        Math.max(0, Math.min(to, end) - Math.max(from, start));
      return {
        inside: inside(a) && inside(b),
        other: [b.x, b.y, b.width, b.height].map(Math.round),
        shared: Math.round(
          span(a.left, a.right, b.left, b.right) *
            span(a.top, a.bottom, b.top, b.bottom),
        ),
      };
    },
    [selectors, width, height],
  );
}

const told = (move) =>
  `sent ${move.sent}x, ${move.positions} positions, y ${move.first} -> ${move.last}, turned back ${move.back}x`;

mkdirSync(out, { recursive: true });
const engines = { chromium, firefox };
const browsers = {};
let covered = 0;
let misplaced = 0;
let broken = 0;
for (const c of cases) {
  const name = nameOf(c);
  browsers[c.engine] ??= await engines[c.engine].launch();
  // Firefox has no mobile emulation: the narrow window alone is the phone.
  const phone = !!c.size.phone && c.engine === "chromium";
  const context = await browsers[c.engine].newContext({
    viewport: c.from ?? { width: c.size.width, height: c.size.height },
    ...(phone && { hasTouch: true, isMobile: true }),
    // The moves themselves are what "appears" looks at.
    reducedMotion: c.appears ? "no-preference" : "reduce",
  });
  let page;
  const errors = [];
  const player = c.player ?? "card";
  const selector = selectorOf(player);
  const anchor = c.anchor ?? "[data-voice-dock]";
  const second = c.together ? selectorOf("soundboard") : null;
  const shown = c.appears ? [selector] : [selector, anchor];
  if (second) shown.push(second);
  const query =
    `?surface=${c.surface}&theme=dark` +
    (c.card ? `&card=${c.card}` : "") +
    (player === "soundboard" || c.together ? "&player=soundboard" : "") +
    (player === "preview" ? "&call=1" : "") +
    (c.appears ? "&bar=off" : "");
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
      for (const who of c.together ? [player, "soundboard"] : [player]) {
        await context.addInitScript(
          ([key, prefs]) => localStorage.setItem(key, prefs),
          [
            `rm:floating:v1:${PLAYERS[who]}`,
            JSON.stringify({
              corner: "bottom-right",
              minimized:
                (c.card === "mixed" || c.card === "reverse") && who === "card",
              ...c.saved,
            }),
          ],
        );
      }
    }
    page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message.split("\n")[0]));
    await page.goto(base + query);
    if (c.card === "mixed") {
      await page.locator(second).waitFor();
      await settle(page, [second, anchor]);
      await page.evaluate(() =>
        window.dispatchEvent(new Event("fixture-card")),
      );
    }
    await page.locator(selector).waitFor({ timeout: 60_000 });
    if (c.card === "reverse") {
      await settle(page, [selector, anchor]);
      await page.evaluate(() =>
        window.dispatchEvent(new Event("fixture-sound")),
      );
    }
    if (second) await page.locator(second).waitFor();
    if (!c.appears) await page.locator(anchor).first().waitFor();
    await settle(page, shown);
    let comes = null;
    if (c.appears) {
      if (await page.locator(anchor).count())
        throw new Error("the dock was up before it was switched on");
      comes = await follow(page, selector, true);
      await page.locator(anchor).first().waitFor({ timeout: 5_000 });
    }
    if (c.keyboard) {
      const input = page.locator("[data-floating-avoid] textarea");
      if (await input.count()) await input.first().focus();
      await page.setViewportSize(c.keyboard);
      await settle(page, shown);
    }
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
    const probed = await probe(page, selector);
    const { box } = probed;
    let { rows } = probed;
    if (second) {
      // A control counts as covered whichever of the two lies on it.
      const other = await probe(page, second);
      rows = rows.map((row, i) => ({
        ...row,
        under: row.under + other.rows[i].under,
      }));
    }
    await page.screenshot({ path: `${out}/${side}-${name}.png` });
    // In a shortened window a control can be out of reach for reasons of its
    // own, so there only what the player takes counts.
    const bad = rows.filter((row) =>
      c.keyboard ? row.blocked || row.under : !row.reached || row.under,
    );
    covered += bad.length;
    let placed = "";
    if (c.keyboard) {
      const at = await placement(page, selector);
      if (!at.inside || at.composer) misplaced += 1;
      const missed = rows.filter((row) => !row.reached && !row.blocked);
      placed =
        `; window ${c.keyboard.width}x${c.keyboard.height} (shortened, no real keyboard)` +
        `, inside it ${at.inside ? "yes" : "NO"}` +
        (at.composer === null
          ? ", no composer"
          : `, ${at.composer}px2 over the composer (${at.focused ? "focused" : "not focused"})`) +
        `, ${missed.length} controls out of reach without the ${player}`;
    }
    if (second) {
      const pair = await pairing(page, [selector, second]);
      if (!pair.inside || pair.shared) misplaced += 1;
      const [x, y, width, height] = pair.other;
      if (c.card === "reverse") {
        if (height !== 292 || box[2] !== 48 || box[3] !== 48)
          throw new Error("expected a bubble and five-row soundboard");
        if (side === "after" && x + width + 8 > box[0]) misplaced += 1;
      }
      if (c.card === "mixed") {
        const bar = await page.locator(anchor).first().boundingBox();
        if (height < 312 || box[2] !== 48 || box[3] !== 48 || !bar)
          throw new Error("expected a tall soundboard, bubble and DM dock");
        if (
          side === "after" &&
          (y < bar.y + bar.height || box[1] < y + height + 8)
        )
          misplaced += 1;
      }
      placed =
        `; with soundboard ${width}x${height} at ${x},${y}` +
        `; both inside the window ${pair.inside ? "yes" : "NO"}` +
        `; ${pair.shared}px2 shared between them`;
    }
    if (comes) {
      const goes = await follow(page, selector, false);
      if (await page.locator(anchor).count())
        throw new Error("the dock stayed after it was switched off");
      // A card kept top right stays still. The default moves at most once
      // each way, straight there and home again.
      if (
        [comes, goes].some((move) =>
          c.saved
            ? move.sent !== 0 ||
              move.positions !== 1 ||
              move.first !== move.last
            : move.sent > 1 || move.back,
        ) ||
        goes.last !== comes.first
      )
        misplaced += 1;
      placed = `; dock comes: ${told(comes)}; dock goes: ${told(goes)}`;
    }
    const leave = rows.filter((row) => row.name === "Leave call");
    if (!leave.length) throw new Error("no Leave button found");
    console.log(
      `${side} ${name}: ${player} ${box[2]}x${box[3]} at ${box[0]},${box[1]}; ` +
        `Leave ${leave.every((row) => row.reached) ? "reached" : "NOT REACHED"}; ` +
        `${rows.length} controls, covered ${bad.length}` +
        bad
          .map(
            (row) =>
              ` | ${row.where} "${row.name}" centre ${row.reached ? "ok" : "MISSED"}, ${row.under}px2 under ${second ? "a player" : `the ${player}`}`,
          )
          .join("") +
        placed,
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
  `${side}: ${cases.length} cases, ${broken} did not run, ${covered} covered controls, ${misplaced} misplaced`,
);
process.exit(broken ? 1 : side === "after" && (covered || misplaced) ? 6 : 0);
