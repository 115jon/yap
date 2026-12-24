// Browser row for the held older page: a reply quote's glide, the main thread held just before the page lands.
// usage: node older.mjs <engine> <into>   into: blocked (300 ms) | plain (no hold, the control)
// Built from row.mjs (the app, its fixtures and helpers) and a tail of its own.
import fs from "node:fs";
import { createRequire } from "node:module";
const { chromium, firefox } = createRequire(import.meta.url)("playwright-core");
const [ENGINE, INTO] = [process.argv[2], process.argv[3]];
const SIDE = process.env.SIDE || "change";
const PORT = Number(process.env.PORT || 5241);
const RUNS = Number(process.env.RUNS || 4);
const CASES = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const png = fs.readFileSync(new URL("./pic.png", import.meta.url));
const hid = (n) => `h-${String(n).padStart(3, "0")}`;
const users = [
  { id: "u-ada", username: "ada", display_name: "Ada Lovelace" },
  { id: "u-grace", username: "grace", display_name: "Grace Hopper" },
  { id: "u-linus", username: "linus", display_name: "Linus" },
];
const START = Date.parse("2026-10-21T10:00:00Z");
// Rows of mixed height: wrapped lines, paragraphs, code, reply lines, pictures with and without a known size.
const message = (i, total) => {
  const author = users[Math.floor(i / 3) % 3];
  let content =
    `Message number ${i}. ${"More words on this line so that it wraps. ".repeat(i % 4)}`.trim();
  if (i % 13 === 6)
    content +=
      "\n" + Array.from({ length: 6 }, (_, n) => `item ${n + 1}`).join("\n");
  if (i % 19 === 4)
    content += "\n```\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```";
  const m = {
    id: `h-${String(i).padStart(3, "0")}`,
    channel_id: "ch-general",
    author_id: author.id,
    author,
    content,
    is_pinned: false,
    created_at: new Date(
      START + i * 60_000 - (i < 30 ? 86_400_000 : 0),
    ).toISOString(),
  };
  if (i % 11 === 2 && i > 4)
    Object.assign(m, {
      reply_to_id: `h-${String(i - 3).padStart(3, "0")}`,
      reply_to: {
        ...m,
        id: `h-${String(i - 3).padStart(3, "0")}`,
        content: `Message number ${i - 3}.`,
      },
    });
  if (i % 17 === 5)
    m.attachments = [
      {
        id: `a${i}`,
        filename: "sketch.png",
        content_type: "image/png",
        size_bytes: 1800,
        width: 640,
        height: 420,
        url: `/scroll-img/dim-${i}.png`,
        file_key: `x/dim-${i}.png`,
      },
    ];
  if (i % 23 === 7)
    m.attachments = [
      {
        id: `b${i}`,
        filename: "photo.png",
        content_type: "image/png",
        size_bytes: 1800,
        url: `/scroll-img/nodim-${i}.png`,
        file_key: `x/nodim-${i}.png`,
      },
    ];
  if (i === total - 1)
    Object.assign(m, {
      reply_to_id: "h-005",
      reply_to: {
        ...m,
        id: "h-005",
        content: "Message number 5.",
        attachments: undefined,
        reply_to: undefined,
        reply_to_id: undefined,
      },
    });
  // Case Bmid: a reply in the middle of the list, to jump from.
  if (i === 135 && CASES.includes("Bmid"))
    Object.assign(m, {
      reply_to_id: "h-104",
      reply_to: {
        ...m,
        id: "h-104",
        content: "Jump far up",
        attachments: undefined,
        reply_to: undefined,
        reply_to_id: undefined,
      },
    });
  // Case P: a reply to a loaded message in the oldest page.
  if (i === 28 && CASES.includes("P"))
    Object.assign(m, {
      attachments: undefined,
      reply_to_id: "h-004",
      reply_to: {
        ...m,
        id: "h-004",
        content: "Jump up there",
        attachments: undefined,
        reply_to: undefined,
        reply_to_id: undefined,
      },
    });
  // Case J2, back down: two replies in mid-list, one to each side.
  if ((i === 126 || i === 127) && CASES.includes("J2")) {
    const up = i === 126;
    Object.assign(m, {
      attachments: undefined,
      reply_to_id: up ? "h-104" : "h-144",
      reply_to: {
        ...m,
        id: up ? "h-104" : "h-144",
        content: up ? "Jump far up" : "Jump far down",
        attachments: undefined,
        reply_to: undefined,
        reply_to_id: undefined,
      },
    });
  }
  return m;
};

async function open(
  browser,
  port,
  w,
  h,
  {
    total = 150,
    delay = 0,
    holdImages = false,
    serveAfter = false,
    touch = false,
    before,
  } = {},
) {
  const context = await browser.newContext({ viewport: null, hasTouch: touch });
  const page = await context.newPage();
  await before(page);
  await page.route(
    /\/components\/chat\/VirtualMessageList\.tsx/,
    async (route) => {
      const response = await route.fetch();
      const code = await response.text();
      const marked = code.replace(
        /virtualizerRef\.current\?\.scrollToIndex\((targetIndex|index),/g,
        (_, n) =>
          `(window.__mark?.("ASK " + ${n}), virtualizerRef.current)?.scrollToIndex(${n},`,
      );
      if (marked === code)
        console.log("  ERROR no ASK mark in the served list");
      // virtua scrolls after an await, so who asked for the end is noted at the ask.
      const ends = marked.replace(
        /virtualizerRef\.current\?\.scrollToIndex\(\s*Math\.max/g,
        '(window.__mark?.("END asked <- " + window.__who?.()), virtualizerRef.current)?.scrollToIndex(Math.max',
      );
      if (ends === marked)
        console.log("  ERROR no END mark in the served list");
      // The list's handle, for the one glide no control of the app starts smoothly.
      const held = ends.replace(
        /useImperativeHandle\(\s*ref,\s*\(\)\s*=>\s*\(/,
        "useImperativeHandle(ref, () => window.__handle = (",
      );
      if (held === ends) console.log("  ERROR no handle in the served list");
      await route.fulfill({ response, body: held });
    },
  );
  // Each commit says how many rows it keeps back; main has no such file.
  await page.route(/\/components\/chat\/held-page\.ts/, async (route) => {
    const response = await route.fetch();
    const code = await response.text();
    const told = code.replace(
      /page\.committed\(holding\)/,
      "(window.__kept?.(from), page.committed(holding))",
    );
    if (told === code) console.log("  ERROR no mark in the served held page");
    await route.fulfill({ response, body: told });
  });
  const range = (a, b) =>
    Array.from({ length: b - a }, (_, i) => message(a + i, total));
  const net = {
    newer: 0,
    holdNewer: false,
    releaseNewer: null,
    older: 0,
    hold: false,
    release: null,
    holdImages,
    images: [],
    post: null,
    posted: null,
  };
  await page.route(/\/api\/channels\/[^/]+\/messages/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const channel = url.pathname.split("/")[3];
    if (req.method() === "POST") {
      const body = req.postDataJSON();
      await new Promise((r) => (net.post = r));
      net.posted = {
        id: "h-900-sent",
        channel_id: channel,
        author_id: "u-me",
        author: { id: "u-me", username: "robin", display_name: "Robin" },
        content: body.content,
        nonce: body.nonce,
        is_pinned: false,
        created_at: new Date().toISOString(),
      };
      return route.fulfill({ json: net.posted });
    }
    if (channel !== "ch-general") {
      return route.fulfill({
        json: {
          messages: Array.from({ length: 30 }, (_, i) => ({
            ...message(i, 1e6),
            id: `r-${i}`,
            channel_id: channel,
            attachments: undefined,
            reply_to: undefined,
            reply_to_id: undefined,
          })),
          hasMoreBefore: false,
          hasMoreAfter: false,
        },
      });
    }
    if (url.searchParams.has("after")) {
      if (!serveAfter) return;
      const start = 30 + 50 * net.newer++;
      if (net.holdNewer) await new Promise((r) => (net.releaseNewer = r));
      const end = Math.min(total, start + 50);
      if (delay) await wait(delay);
      return route.fulfill({
        json: {
          messages: range(start, end),
          hasMoreBefore: true,
          hasMoreAfter: end < total,
        },
      });
    }
    if (url.searchParams.has("around"))
      return route.fulfill({
        json: {
          messages: range(0, 30),
          hasMoreBefore: false,
          hasMoreAfter: true,
        },
      });
    if (!url.searchParams.has("before"))
      return route.fulfill({
        json: {
          messages: range(total - 50, total),
          hasMoreBefore: true,
          hasMoreAfter: false,
        },
      });
    const k = net.older++;
    if (net.hold) await new Promise((r) => (net.release = r));
    if (delay) await wait(delay);
    const end = total - 50 - 50 * k;
    const start = Math.max(0, end - 50);
    await route.fulfill({
      json: { messages: range(start, end), hasMoreBefore: start > 0 },
    });
  });
  await page.route(/\/scroll-img\//, async (route) => {
    if (net.holdImages) await new Promise((r) => net.images.push(r));
    await route.fulfill({ body: png, contentType: "image/png" });
  });
  await page.addInitScript(() => localStorage.setItem("paged", "1"));
  // Slowed measurement: every size report arrives RO ms late, in the order the observers were made.
  const late = Number(process.env.RO || 0);
  if (late)
    await page.addInitScript((late) => {
      const Real = window.ResizeObserver;
      window.ResizeObserver = class extends Real {
        constructor(cb) {
          super((entries, o) => {
            if (window.__slow) setTimeout(() => cb(entries, o), late);
            else cb(entries, o);
          });
        }
      };
    }, late);
  // Slowed CPU without CDP (Firefox): burn BUSY ms of the main thread in every frame.
  const busy = Number(process.env.BUSY || 0);
  if (busy)
    await page.addInitScript((ms) => {
      const tick = () => {
        if (window.__slow) {
          const t = performance.now();
          while (performance.now() - t < ms);
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, busy);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 120)));
  await page.goto(
    `http://127.0.0.1:${port}/ui-fixtures?surface=shell-chat&theme=light`,
    { waitUntil: "domcontentloaded" },
  );
  await page.locator(`#message-${hid(total - 1)}`).waitFor({ timeout: 40_000 });
  await wait(1500);
  if (process.env.CPU && browser.browserType().name() === "chromium")
    await (
      await context.newCDPSession(page)
    ).send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.CPU) });
  return { context, page, net, errors };
}

const list = (page, fn, arg) =>
  page.locator("[data-message-scroller]").first().evaluate(fn, arg);
const store = (page, action) =>
  page.evaluate(async (action) => {
    const { useChatStore } = await import("/src/stores/chat-store.ts");
    useChatStore.getState().dispatch(action);
  }, action);
const wheel = async (page, dy, pause = 250) => {
  const box = await page
    .locator("[data-message-scroller]")
    .first()
    .boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, dy);
  await wait(pause);
};
const extra = (i, content, more = {}) => ({
  type: "APPEND_MESSAGE",
  message: {
    ...message(i, 1e6),
    reply_to: undefined,
    reply_to_id: undefined,
    attachments: undefined,
    content,
    ...more,
  },
});
// How far a row's middle is from the middle of the list, and how far it goes in the 60 frames after.
const centred = (page, id) =>
  page.evaluate(
    (id) =>
      new Promise((done) => {
        const l = document.querySelector("[data-message-scroller]");
        const at = () => {
          const el = document.getElementById(`message-${id}`);
          return el
            ? el.getBoundingClientRect().top -
                l.getBoundingClientRect().top +
                el.offsetHeight / 2 -
                l.clientHeight / 2
            : null;
        };
        const off = at();
        if (off === null) return done({ off: "gone", drift: 0 });
        let drift = 0,
          n = 0;
        const tick = () => {
          const now = at();
          drift = Math.max(drift, now === null ? 1e6 : Math.abs(now - off));
          if (++n < 60) requestAnimationFrame(tick);
          else done({ off: Math.round(off), drift });
        };
        requestAnimationFrame(tick);
      }),
    id,
  );
const reply = (i, to, content) =>
  extra(i, "See above", {
    reply_to_id: hid(to),
    reply_to: {
      ...message(to, 1e6),
      content,
      attachments: undefined,
      reply_to: undefined,
      reply_to_id: undefined,
    },
  });

// --- the row ---------------------------------------------------------------

// The reply quote's target: far enough from the top of what is loaded to be centred without the older page.
const TARGET = 120;
const BLOCK = INTO === "blocked" ? 300 : 0;
// Sent at the glide's speed, not after a delay: Chromium's glide starts slowly.
const SPEED = Number(process.env.SPEED || 60);

// Before the app loads: where the smooth scroll is asked to go.
const early = () => {
  const P = Element.prototype;
  window.__s = () => document.querySelector("[data-message-scroller]");
  const real = P.scrollTo;
  P.scrollTo = function (...a) {
    if (
      window.__armed &&
      this === window.__s() &&
      a[0]?.behavior === "smooth" &&
      !window.__glide
    )
      window.__glide = { from: this.scrollTop, to: a[0].top };
    return real.apply(this, a);
  };
};

/**
 * Watch the glide frame by frame. Once it is at speed and has far to go, have the older page answered and
 * hold the main thread, so that the page is waiting when the thread is free.
 */
const watch = (page) =>
  page.evaluate(
    async ({ block, speed }) => {
      const { useChatStore } = await import("/src/stores/chat-store.ts");
      const s = window.__s();
      const had = useChatStore.getState().messages.length;
      const r = (window.__r = { frames: [], height: s.scrollHeight });
      const left = () => Math.round(Math.abs(s.scrollTop - window.__glide.to));
      useChatStore.subscribe((state) => {
        if (r.landed || !window.__glide || state.messages.length < had + 10)
          return;
        r.landed = { t: performance.now(), left: left() };
      });
      // The first commit after the page reached the app that keeps rows back.
      window.__kept = (rows) => {
        if (r.kept || !rows || !window.__glide) return;
        r.kept = { t: performance.now(), rows, left: left() };
      };
      window.__armed = true;
      let last = s.scrollTop;
      const tick = () => {
        const top = s.scrollTop;
        const step = Math.abs(top - last);
        last = top;
        r.frames.push([
          Math.round(performance.now()),
          Math.round(top),
          s.scrollHeight,
        ]);
        if (window.__glide && !r.fired && step >= speed && left() >= 400) {
          r.fired = {
            t: performance.now(),
            step: Math.round(step),
            left: left(),
          };
          window.__go();
          const end = performance.now() + block;
          while (performance.now() < end);
          r.freed = { t: performance.now() };
        }
        if (r.frames.length < 600) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { block: BLOCK, speed: SPEED },
  );

const fromEnd = (page) =>
  list(page, (s) => Math.round(s.scrollHeight - s.scrollTop - s.clientHeight));

const one = async (browser) => {
  let go;
  const there = new Promise((r) => (go = r));
  const before = async (page) => {
    await page.exposeFunction("__go", () => {
      const { net: held } = c;
      held.release?.();
      go(true);
    });
    await page.addInitScript(early);
  };
  const c = await open(browser, PORT, 900, 700, { before });
  const { page, context, net } = c;
  const backstop = [];
  page.on("console", (m) => {
    if (m.text().includes("Held rows")) backstop.push(m.text());
  });
  try {
    net.hold = true;
    await store(page, reply(150, TARGET, "Jump here please"));
    await wait(900);
    // Up until the older page is asked for; it stays unanswered. Then back to the end.
    for (let k = 0; k < 20 && !net.release; k++) await wheel(page, -900, 300);
    if (!net.release) return { void: "no older page was asked for" };
    for (let k = 0; k < 20 && (await fromEnd(page)) > 1; k++)
      await wheel(page, 1500, 300);
    await wait(900);
    if ((await fromEnd(page)) > 1) return { void: "not back at the end" };
    await watch(page);
    await page
      .locator("#message-h-150")
      .getByText("Jump here please")
      .evaluate((q) =>
        q.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        ),
      );
    if (!(await Promise.race([there, wait(4000)])))
      return {
        void: `the glide never reached ${SPEED} px a frame with 400 px to go`,
      };
    await wait(3500);
    const r = await page.evaluate(() => window.__r);
    const at = await centred(page, hid(TARGET));
    const height = await list(page, (s) => s.scrollHeight);
    if (!r.landed) return { void: "the page did not reach the app" };
    // A page that came in after the glide tries nothing.
    if (r.landed.left <= 60)
      return {
        void: `the page reached the app ${r.landed.left} px from the target`,
      };
    const grown = r.frames.find((f) => f[2] >= r.height + 1500);
    return {
      step: r.fired.step,
      left: r.fired.left,
      landedAfter: Math.round(r.landed.t - r.freed.t),
      landedLeft: r.landed.left,
      rowsAfter: grown ? Math.round(grown[0] - r.landed.t) : null,
      off: at.off,
      drift: Math.round(at.drift),
      held: r.kept?.rows ?? 0,
      heldAfter: r.kept ? Math.round(r.kept.t - r.landed.t) : null,
      heldLeft: r.kept?.left ?? null,
      letGo: height >= r.height + 1500,
      backstop: backstop.length,
    };
  } finally {
    await context.close();
  }
};

const browser = await (ENGINE === "firefox" ? firefox : chromium).launch({
  headless: false,
  ...(ENGINE === "firefox"
    ? {
        firefoxUserPrefs: { "media.volume_scale": "0.0" },
        args: ["-width", "900", "-height", "800"],
      }
    : {
        args: [
          "--window-size=900,800",
          "--window-position=0,0",
          "--mute-audio",
        ],
      }),
});
console.log(`BROWSER ${SIDE} ${ENGINE} ${browser.version()}`);

const tried = async () => {
  for (let t = 0; ; t++) {
    const r = await one(browser).catch((e) => ({
      void: `ERROR ${String(e.message).split("\n")[0].slice(0, 120)}`,
    }));
    if (!r.void || t === 2) return r;
  }
};

const seen = [];
for (let k = 0; k < RUNS; k++) {
  const r = await tried();
  if (r.void) {
    console.log(`  run ${SIDE} ${ENGINE} older ${INTO}: VOID ${r.void}`);
    continue;
  }
  const arrived = typeof r.off === "number" && Math.abs(r.off) <= 60;
  // With nothing held a run says nothing for the change, so it is no pass there.
  const pass =
    arrived &&
    r.letGo &&
    r.drift <= 5 &&
    r.backstop === 0 &&
    (SIDE !== "change" || r.held > 0);
  seen.push({ ...r, arrived, pass });
  console.log(
    `  run ${SIDE} ${ENGINE} older ${INTO}: ${arrived ? "ARRIVED" : "SHORT"} ${pass ? "PASS" : "FAIL"}, ` +
      `sent at ${r.step} px a frame with ${r.left} to go, the page reached the app ${r.landedAfter} ms after ` +
      `the thread was free with ${r.landedLeft} to go, ` +
      `${r.held ? `HELD ${r.held} rows ${r.heldAfter} ms later with ${r.heldLeft} to go` : "NOTHING HELD"}, rows in the list ${r.rowsAfter} ms later, ` +
      `off ${r.off}, drift ${r.drift}, ${r.letGo ? "let go" : "NOT LET GO"}, backstop ${r.backstop}`,
  );
}
const n = (f) => seen.filter(f).length;
console.log(
  `CELL ${SIDE} ${ENGINE} older ${INTO}: pass ${n((s) => s.pass)}/${seen.length} of ${RUNS}, ` +
    `held ${n((s) => s.held > 0)}, arrived ${n((s) => s.arrived)}, short ${n((s) => !s.arrived)}, let go ${n((s) => s.letGo)}, ` +
    `backstop ${n((s) => s.backstop > 0)}`,
);
await browser.close();
