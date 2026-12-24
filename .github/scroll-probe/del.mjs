/* oxlint-disable no-unused-vars, no-useless-escape, prefer-const */
if (process.env.DRY) {
  console.log("  ERROR DRY=1: a stub was bypassed, no browser is started");
  process.exit(97);
} // Main against the branch on the same paged fixture. usage: node cmp.mjs [cases: 1,2,3,4,5,6] [sizes] [repeat]
import fs from "node:fs";
import { createRequire } from "node:module";
import { failed, machine, samples } from "./machine.mjs";
const { chromium } = createRequire(import.meta.url)("playwright-core");

const BUILDS = [
  ["main", 5242],
  ["branch", 5241],
];
const CASES = (process.argv[2] || "1,2,3,4,5,6").split(",");
const SIZES = (process.argv[3] || "900x700,390x844")
  .split(",")
  .map((s) => s.split("x").map(Number));
const REPEAT = Number(process.argv[4] || 1);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const png = fs.readFileSync(new URL("./pic.png", import.meta.url));

const users = [
  { id: "u-ada", username: "ada", display_name: "Ada Lovelace" },
  { id: "u-grace", username: "grace", display_name: "Grace Hopper" },
  { id: "u-linus", username: "linus", display_name: "Linus" },
];
const START = Date.parse("2026-10-21T10:00:00Z");
// Rows of mixed height: wrapped lines, paragraphs, code, reply lines, pictures with and without a known size.
// Case HOVER: replies under the reader's hand, each with a reaction and a quote that fills its row.
const HOVER_ROWS = {
  134: { to: 131, text: "A reply to look at under the day label." },
  146: {
    to: 104,
    text: "A reply with a first line long enough to reach the right end of its row, so that a bar over it has words under it, and more words.",
  },
  147: { to: 110, own: true, text: "Yes, see @" },
  148: { to: 116, text: "@ and a link in its first line" },
};
const FULL_ROWS = [141, 129];
const LONG_QUOTE =
  "A quote that goes on for so long that it fills the width of its row and is cut off at the end, as a long quote is, with yet more words after that.";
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
  // Case JUMPF: a reply near h-005 to a message that is not loaded there.
  if (i === 13 && CASES.includes("JUMPF")) {
    m.reply_to_id = "h-120";
    m.reply_to = {
      ...m.reply_to,
      id: "h-120",
      content: "Message number 120.",
    };
  }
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
  // Case BARSWEEP: everything a row can hold, on two rows with a header and a short row above.
  if (FULL_ROWS.includes(i) && CASES.includes("BARSWEEP"))
    Object.assign(m, {
      content: `See http://127.0.0.1:${PORT}/about for more.`,
      updated_at: m.created_at,
      reactions: [
        { emoji: "\u{1F389}", count: 1, me: false, users: ["u-ada"] },
      ],
      attachments: [
        {
          id: `f${i}`,
          filename: "sketch.png",
          content_type: "image/png",
          size_bytes: 1800,
          width: 320,
          height: 120,
          url: `/scroll-img/dim-${i}.png`,
          file_key: `x/dim-${i}.png`,
        },
      ],
      reply_to_id: hid(i - 3),
      reply_to: {
        ...m,
        id: hid(i - 3),
        content: `Message number ${i - 3}.`,
        attachments: undefined,
        reply_to: undefined,
        reply_to_id: undefined,
      },
    });
  const hover = CASES.includes("HOVER") && HOVER_ROWS[i];
  if (hover) {
    const who = hover.own
      ? { id: "u-me", username: "robin", display_name: "Robin" }
      : author;
    Object.assign(m, {
      author_id: who.id,
      author: who,
      // A link that stays on the page's host.
      content: hover.text.replace("@", `http://127.0.0.1:${PORT}/about`),
      attachments: undefined,
      reactions: [
        { emoji: "\u{1F389}", count: 1, me: false, users: ["u-ada"] },
      ],
      reply_to_id: hid(hover.to),
      reply_to: {
        id: hid(hover.to),
        channel_id: m.channel_id,
        author_id: users[0].id,
        author: users[0],
        content: LONG_QUOTE,
        created_at: m.created_at,
      },
    });
  }
  return m;
};

// The names of the fixture's signed-in user, as its source has them.
const ownNames = () => {
  const source = fs.readFileSync(
    `${process.env.SOURCES}/src/components/dev/UiFixtures.tsx`,
    "utf8",
  );
  const found = source.match(
    /id: "u-me",\s*username: "(\w+)",\s*display_name: "(\w+)"/,
  );
  if (!found) throw new Error("the fixture's user is not found");
  return found.slice(1);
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
    // A row served sixteen lines tall.
    tall = null,
    theme = "light",
    // The channel was last read then; by default after its last message.
    readAt = null,
    // The window never has the focus.
    away = false,
    // The kind of message load that waits for net.answer(true or false).
    gate = null,
    // The row that says the page is up; false: none is waited for.
    ready = `#message-${hid(total - 1)}`,
    // Touch by default on a narrow page.
    touch = w < 768,
    // The message the channel is opened at, as from a notification.
    jump = null,
  } = {},
) {
  const context = await browser.newContext({
    viewport: { width: w, height: h },
    hasTouch: touch,
    isMobile: false,
    ...(process.env.DSF && { deviceScaleFactor: Number(process.env.DSF) }),
    ...(process.env.CLIP && {
      recordVideo: { dir: process.env.CLIP, size: { width: w, height: h } },
    }),
  });
  // A clip or a picture shows the local page and nothing from anywhere else.
  const shown = process.env.CLIP || process.env.SHOTS;
  if (shown) {
    // The fixture's signed-in user goes by another name in one.
    await context.route(/\/dev\/UiFixtures\.tsx/, async (route) => {
      const response = await route.fetch();
      let body = await response.text();
      for (const name of ownNames())
        body = body.replaceAll(
          new RegExp(`\\b${name}\\b`, "g"),
          /^[A-Z]/.test(name) ? "Robin" : "robin",
        );
      if (readAt) {
        const dated = body.replace(
          /(["']?ch-general["']?\s*:\s*)at\(0\)/g,
          `$1"${readAt}"`,
        );
        if (dated === body)
          console.log("  ERROR no read time in the served fixture");
        body = dated;
      }
      await route.fulfill({ response, body });
    });
  }
  if (shown)
    await context.route(/^/, (route) => {
      const url = route.request().url();
      return url.startsWith(`http://127.0.0.1:${port}/`)
        ? route.fallback()
        : route.abort();
    });
  if (away)
    await context.addInitScript(() => {
      Document.prototype.hasFocus = () => false;
    });
  const page = await context.newPage();
  page.__since = Date.now();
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
      // STALL groups: each scroll end virtua reports, in either build.
      let body = ends;
      if (process.env.STALL !== undefined) {
        body = ends
          .replace(
            /onScrollEnd:\s*\(\)\s*=>\s*\{/,
            'onScrollEnd: () => { window.__mark?.("REST");',
          )
          .replace(
            /onScrollEnd:\s*handleRest\b/,
            'onScrollEnd: () => { window.__mark?.("REST"); handleRest(); }',
          );
        if (body === ends)
          console.log("  ERROR no REST mark in the served list");
      }
      await route.fulfill({ response, body });
    },
  );
  const range = (a, b) =>
    Array.from({ length: b - a }, (_, i) => {
      const m = message(a + i, total);
      return m.id === tall
        ? {
            ...m,
            content: Array.from({ length: 16 }, (_, k) => `tall ${k}`).join(
              "\n",
            ),
          }
        : m;
    });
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
    gate,
    failing: null,
    answer: null,
    // How often each kind of load was asked for.
    asks: {},
    // Newer messages: answer that there are none.
    empty: false,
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
    const kind =
      ["around", "after", "before"].find((k) => url.searchParams.has(k)) ??
      "newest";
    net.asks[kind] = (net.asks[kind] || 0) + 1;
    // Fails at once.
    if (net.failing === kind) return route.abort("failed");
    if (net.gate === kind && !(await new Promise((r) => (net.answer = r))))
      return route.abort("failed");
    if (url.searchParams.has("after")) {
      if (net.empty)
        return route.fulfill({
          json: { messages: [], hasMoreBefore: true, hasMoreAfter: false },
        });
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
  await page.addInitScript((id) => (window.__jump = id), jump);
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
    `http://127.0.0.1:${port}/ui-fixtures?surface=shell-chat&theme=${theme}${shown ? "&copy=landing" : ""}`,
    { waitUntil: "domcontentloaded" },
  );
  if (ready) await page.locator(ready).waitFor({ timeout: 40_000 });
  await wait(1500);
  if (process.env.CPU && browser.browserType().name() === "chromium")
    await (
      await context.newCDPSession(page)
    ).send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.CPU) });
  return { context, page, net, errors };
}

const list = (page, fn, arg) =>
  page.locator("[data-message-scroller]").first().evaluate(fn, arg);
const fromBottom = (page) =>
  list(page, (l) => Math.round(l.scrollHeight - l.scrollTop - l.clientHeight));
const anchor = (page) =>
  list(page, (l) => {
    const top = l.getBoundingClientRect().top;
    const rows = [...l.querySelectorAll('[id^="message-"]')]
      .map((el) => ({ id: el.id, y: el.getBoundingClientRect().top - top }))
      .sort((a, b) => a.y - b.y);
    return rows.find((r) => r.y >= 40) ?? null;
  });
// Sample a row's painted position every frame: the final move and the worst one on the way.
const watch = async (page, a) => {
  await list(
    page,
    (l, a) => {
      const w = (window.__watch = {
        worst: 0,
        final: null,
        frames: 0,
        on: true,
      });
      const sample = () => {
        const el = document.getElementById(a.id);
        const y = el
          ? el.getBoundingClientRect().top - l.getBoundingClientRect().top
          : null;
        w.final = y === null ? "gone" : Math.round(y - a.y);
        if (y !== null && Math.abs(y - a.y) > Math.abs(w.worst))
          w.worst = Math.round(y - a.y);
        w.frames++;
        if (w.on) requestAnimationFrame(() => setTimeout(sample, 0));
      };
      sample();
    },
    a,
  );
  return async () => {
    const r = await page.evaluate(() => {
      window.__watch.on = false;
      return window.__watch;
    });
    return `${r.final}${r.worst !== r.final ? ` (worst frame ${r.worst})` : ""}`;
  };
};
const perturb = async (page, action, ms = 1200) => {
  const a = await anchor(page);
  const stop = await watch(page, a);
  await action();
  await wait(ms);
  return stop();
};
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
const scrollUp = async (page, px) => {
  for (let left = px; left > 0; left -= 350)
    await wheel(page, -Math.min(350, left));
  await wait(900);
};
// Rows wholly above the viewport that are in the DOM, nearest first.
const above = (page) =>
  list(page, (l) => {
    const top = l.getBoundingClientRect().top;
    return [...l.querySelectorAll('[id^="message-"]')]
      .map((el) => ({
        id: el.id.slice(8),
        b: el.getBoundingClientRect().bottom - top,
      }))
      .filter((r) => r.b < -5)
      .sort((a, b) => b.b - a.b)
      .map((r) => r.id);
  });
const height = (page, id) =>
  page.evaluate(
    (id) => document.getElementById(`message-${id}`)?.offsetHeight ?? null,
    id,
  );
const tail = (page) =>
  list(page, (l) => {
    const rows = [...l.querySelectorAll('[id^="message-"]')]
      .map((el) => ({
        id: el.id.slice(8),
        b: el.getBoundingClientRect().bottom,
      }))
      .sort((a, b) => b.b - a.b);
    return {
      id: rows[0]?.id,
      hidden: Math.max(
        0,
        Math.round(rows[0].b - l.getBoundingClientRect().bottom),
      ),
      fromBottom: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight),
    };
  });
const tailText = async (page) => {
  const t = await tail(page);
  return `newest ${t.id.startsWith("pending") ? "pending" : t.id} hidden ${t.hidden}, ${t.fromBottom} from bottom`;
};

// Per frame, reading downward: rows only ever move up.
const framesDown = async (page) => {
  await list(page, () => {
    const s = (window.__down = {
      frames: 0,
      back: 0,
      worst: 0,
      blank: 0,
      lost: 0,
      step: 0,
      on: true,
    });
    let prev = null;
    const sample = () => {
      const l = document.querySelector("[data-message-scroller]");
      const box = l.getBoundingClientRect();
      const rows = new Map();
      let covered = 0;
      for (const el of l.querySelectorAll('[id^="message-"]')) {
        const r = el.getBoundingClientRect();
        if (r.bottom > box.top && r.top < box.bottom) {
          rows.set(el.id, r.top - box.top);
          covered += Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
        }
      }
      s.frames++;
      // Day dividers and row gaps are inside rows' wrappers, so allow for them.
      if (box.height - covered > 120) s.blank++;
      if (prev) {
        const d = [...rows]
          .filter(([id]) => prev.has(id))
          .map(([id, y]) => y - prev.get(id))
          .sort((a, b) => a - b);
        if (!d.length) {
          s.lost++;
          (s.log ??= []).push(
            `f${s.frames} top ${s.top}->${Math.round(l.scrollTop)} h ${s.h}->${l.scrollHeight} ${[...prev.keys()].map((k) => k.slice(10)).join(",")} => ${[...rows.keys()].map((k) => k.slice(10)).join(",") || "none"}`,
          );
        } else {
          const m = d[Math.floor(d.length / 2)];
          if (m > 2) {
            s.back++;
            s.worst = Math.max(s.worst, Math.round(m));
          }
          s.step = Math.min(s.step, Math.round(m));
        }
      }
      s.top = Math.round(l.scrollTop);
      s.h = l.scrollHeight;
      prev = rows;
      if (s.on) requestAnimationFrame(() => setTimeout(sample, 0));
    };
    sample();
  });
  return () =>
    page.evaluate(() => {
      window.__down.on = false;
      return window.__down;
    });
};

// The three live delete faults. usage: node del3.gen.mjs [cases: A,B,C] [runs] [chromium,firefox] ; DEBUG=1 logs frames of bad runs
const { firefox } = createRequire(import.meta.url)("playwright-core");
const PORT = Number(process.env.PORT || 5241);
const WHICH = (process.argv[2] || "A,B,C").split(",");
const RUNS = Number(process.argv[3] || 20);
const ENGINES = (process.argv[4] || "chromium,firefox").split(",");
const GAPS = (process.env.GAPS || "-1,0,4,16,40").split(",").map(Number);
const SIZE = (process.env.SIZE || "900x700").split("x").map(Number);
const hid = (n) => `h-${String(n).padStart(3, "0")}`;
const end = (page) =>
  list(page, (l) => Math.round(l.scrollHeight - l.scrollTop - l.clientHeight));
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
const removeEach = (page, ids, gap) =>
  page.evaluate(
    async ([ids, gap]) => {
      const { useChatStore } = await import("/src/stores/chat-store.ts");
      const task = () =>
        new Promise((r) => {
          const c = new MessageChannel();
          c.port1.onmessage = r;
          c.port2.postMessage(0);
        });
      for (const id of ids) {
        window.__mark?.(`delete ${id}`);
        useChatStore.getState().dispatch({ type: "DELETE_MESSAGE", id });
        // gap -1: all in one task; 0: the next task, usually the same frame.
        if (gap > 0) await new Promise((r) => setTimeout(r, gap));
        else if (gap === 0) await task();
      }
    },
    [ids, gap],
  );
// Per-frame record of the list, for a bad run.
const recorder = () => {
  const log = (window.__f = []);
  const t0 = performance.now();
  let last = "";
  const l = document.querySelector("[data-message-scroller]");
  l.addEventListener("scroll", () =>
    log.push(
      `${Math.round(performance.now() - t0)} scroll event st ${Math.round(l.scrollTop)} short ${Math.round(l.scrollHeight - l.scrollTop - l.clientHeight)}`,
    ),
  );
  window.__slow = true;
  const fine = window.__traceRows,
    num = (v) => (fine ? Number(v).toFixed(3) : Math.round(v));
  const removed = (id) => {
    const row = l.querySelector(`[data-row-id="${id}"]`),
      a = document.getElementById(window.__a);
    return ` row h ${row ? row.getBoundingClientRect().height.toFixed(3) : "not in DOM"} row top ${row ? (row.getBoundingClientRect().top - l.getBoundingClientRect().top).toFixed(3) : "-"} st ${l.scrollTop.toFixed(3)} sh ${l.scrollHeight} y ${a ? (a.getBoundingClientRect().top - l.getBoundingClientRect().top).toFixed(3) : "gone"}`;
  };
  window.__mark = (x) =>
    log.push(
      `${Math.round(performance.now() - t0)} ${x}${fine && x.startsWith("delete ") ? removed(x.slice(7)) : ""}`,
    );
  const who = () =>
    new Error().stack
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(1, 1 + 2 * (window.__deep || 4))
      .map((x) => {
        const m = x.match(
          /^(?:at )?([^\s(@]*)[\s(@]*.*\/([^\/?:]+)[^\/]*?:(\d+):\d+\)?$/,
        );
        return m ? `${m[1] || "?"}:${m[2]}:${m[3]}` : null;
      })
      .filter((x) => x && !/record|who/.test(x))
      .slice(0, window.__deep || 4)
      .join(" < ");
  window.__who = who;
  const prop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
  Object.defineProperty(l, "scrollTop", {
    configurable: true,
    get() {
      return prop.get.call(this);
    },
    set(v) {
      const b = prop.get.call(this);
      prop.set.call(this, v);
      window.__mark(
        `set ${num(v)}${fine ? ` (st ${num(b)} -> ${num(prop.get.call(this))})` : ""} <- ${who()}`,
      );
    },
  });
  for (const fn of ["scrollTo", "scrollBy"]) {
    const real = l[fn];
    l[fn] = function (...a) {
      const b = this.scrollTop;
      const out = real.apply(this, a);
      window.__mark(
        `${fn} ${num(a[0]?.top ?? a[1] ?? 0)}${a[0]?.behavior ? ` ${a[0].behavior}` : ""}${fine ? ` (st ${num(b)} -> ${num(this.scrollTop)})` : ""} <- ${who()}`,
      );
      return out;
    };
  }
  const tick = () => {
    const s = `st ${num(l.scrollTop)} sh ${l.scrollHeight} short ${Math.round(l.scrollHeight - l.scrollTop - l.clientHeight)} rows ${l.querySelectorAll("[data-row-id]").length}${window.__a ? ` y ${document.getElementById(window.__a) ? num(document.getElementById(window.__a).getBoundingClientRect().top - l.getBoundingClientRect().top) : "gone"}` : ""}`;
    if (s !== last)
      log.push(`${Math.round(performance.now() - t0)} frame ${s}`);
    last = s;
    requestAnimationFrame(tick);
  };
  tick();
};
const record = (page) => page.evaluate(recorder);
// HOLDLOG=1, the change only: who starts, aims, halts and ends a jump, in the run's log. The page's own list-hold
// and hold-place are wrapped while it runs; no chat file differs. Reads no layout of its own.
// HALT=v1 or v2: the page's halt writes a place 1 px off, v1 then the place it had, v2 leaves that to the held row.
// v1s is v1 with a step of at least one pixel of the screen; old writes the place the list already has.
// glide is the page's own halt while a glide is known, else old.
// Upwards, at the top downwards; in a list too short to scroll it writes nothing. HALT=now: as it is.
const watchHold = (page) =>
  page.evaluate(async (variant) => {
    const { ListHold } = await import("/src/components/chat/list-hold.ts");
    const { HoldPlace } = await import("/src/components/chat/hold-place.tsx");
    const say = (text) => window.__mark(`HOLD ${text}`);
    const glide = (h) => (h.glide ? (h.glide.up ? "up" : "down") : "none");
    const jump = (h) =>
      h.jump
        ? `${h.jump.id}${h.jump.smooth ? " smooth" : ""}${h.jump.aimed ? " aimed" : ""}${h.jump.glided ? " glided" : ""}`
        : "none";
    const state = (h) =>
      `known ${h.known.toFixed(1)} glide ${glide(h)} jump ${jump(h)} atEnd ${h.atEnd.current} place ${h.place ? h.place.id : "none"}`;
    const list = ListHold.prototype;
    if (variant) {
      const real = list.halt;
      list.halt = function () {
        const s = this.scroller;
        this.look();
        const running = this.jump;
        const atEnd = this.atEnd.current;
        const top = s.scrollTop;
        if (variant === "now" || (variant === "glide" && this.glide))
          real.call(this);
        else if (variant === "old" || variant === "glide")
          s.scrollTo({ top, behavior: "instant" });
        else if (s.scrollHeight - s.clientHeight >= 1) {
          const step =
            variant === "v1s" ? Math.max(1, 1 / window.devicePixelRatio) : 1;
          s.scrollTo({
            top: top + (top >= 1 ? -step : step),
            behavior: "instant",
          });
          say(
            `halt wrote, now at ${s.scrollTop.toFixed(2)}, ratio ${window.devicePixelRatio}`,
          );
          if (variant !== "v2") s.scrollTo({ top, behavior: "instant" });
        }
        const off = s.scrollTop - top;
        const right = Math.abs(off) < (variant === "v2" ? 1.6 : 0.6);
        say(
          `halt done: ${variant} ${off.toFixed(2)} px off${right ? "" : " NOT RIGHT"}, known ${this.known === s.scrollTop ? "right" : "NOT RIGHT"}, jump ${this.jump === running ? "kept" : "NOT KEPT"}, atEnd ${this.atEnd.current === atEnd ? "kept" : "NOT KEPT"}`,
        );
      };
    }
    let starts = 0;
    for (const name of [
      "startJump",
      "aimed",
      "halt",
      "stopJump",
      "settle",
      "rested",
      "scrolled",
      "watchGlide",
      "input",
      "keep",
    ]) {
      const real = list[name];
      list[name] = function (...args) {
        if (name === "startJump") starts++;
        say(
          `${name}${name === "startJump" ? ` ${args[0]}` : ""}: ${state(this)}`,
        );
        return real.apply(this, args);
      };
    }
    const wait = list.wait;
    list.wait = function () {
      if (this.jump && !this.jump.glided)
        say(`wait 300, not started: ${state(this)}`);
      return wait.call(this);
    };
    const askAgain = list.askAgain;
    list.askAgain = function () {
      const before = state(this);
      const asked = askAgain.call(this);
      if (asked) say(`second ask made: ${before}`);
      return asked;
    };
    const look = list.look;
    list.look = function () {
      const known = this.known;
      const before = state(this);
      const theirs = look.call(this);
      if (theirs)
        say(
          `look: READER'S MOVE ${(this.known - known).toFixed(1)}, before it ${before}`,
        );
      return theirs;
    };
    const scripted = list.scripted;
    list.scripted = function (from, options, relative) {
      say(
        `scripted ${relative ? "by" : "to"} ${options?.top?.toFixed?.(1)} ${options?.behavior ?? "auto"} from ${from.toFixed(1)}: ${state(this)}`,
      );
      return scripted.call(this, from, options, relative);
    };
    const did = HoldPlace.prototype.componentDidUpdate;
    HoldPlace.prototype.componentDidUpdate = function (props, state_, before) {
      const h = this.props.hold;
      const running = h.jump;
      if (before)
        say(
          `rows removed, keeps ${before === "bottom" ? "the end" : `${before.id} at ${before.y.toFixed(1)}`}: ${state(h)}`,
        );
      const count = starts;
      did.call(this, props, state_, before);
      if (before && running)
        say(
          starts > count
            ? "onReaim CALLED"
            : `onReaim NOT CALLED, jump now ${jump(h)}`,
        );
    };
    const timeout = window.setTimeout;
    window.setTimeout = (run, ms, ...args) => {
      if (ms !== 200) return timeout.call(window, run, ms, ...args);
      say("waits for the earlier scroll, 200 ms at most");
      return timeout.call(
        window,
        () => {
          say("200 ms over");
          run();
        },
        ms,
      );
    };
    say("on");
  }, process.env.HALT);
const cases = {
  // At the bottom, three messages above deleted one by one; then someone sends one.
  async A(browser, w, h, i) {
    const { context, page } = await open(browser, PORT, w, h);
    await record(page);
    const gap = GAPS[i % GAPS.length];
    await removeEach(page, [146, 145, 144].map(hid), gap);
    await wait(900);
    const first = await end(page);
    await store(page, extra(150, "After the delete"));
    await wait(900);
    const second = await end(page);
    const log =
      first > 1 || second > 1 ? await page.evaluate(() => window.__f) : null;
    await context.close();
    return { bad: !!log, text: `gap ${gap}: ${first}/${second}`, log };
  },
  // Smooth jump to a loaded message while a message on the way is deleted.
  async B(browser, w, h, i, this_name) {
    const { context, page } = await open(browser, PORT, w, h);
    const target = hid(104);
    await store(
      page,
      extra(150, "See above", {
        reply_to_id: target,
        reply_to: {
          ...message(104, 1e6),
          content: "Jump here please",
          attachments: undefined,
          reply_to: undefined,
          reply_to_id: undefined,
        },
      }),
    );
    await wait(900);
    // B2: the jump starts a little above the end, so the reader is not "at the bottom".
    if (this_name === "B2") await wheel(page, -100, 900);
    // Bmid: the jump starts in mid-list and the row removed is below the view,
    // so no earlier scroll is waited for.
    const mid = this_name === "Bmid";
    if (mid) {
      for (let k = 0; k < 60; k++) {
        const y = await list(page, (l) => {
          const el = document.getElementById("message-h-135");
          return el
            ? el.getBoundingClientRect().top - l.getBoundingClientRect().top
            : -1;
        });
        if (y > 100) break;
        await wheel(page, -100, 150);
      }
      await wait(900);
    }
    // STACK=14: that many callers behind each scroll write, not 4.
    if (process.env.STACK)
      await page.evaluate((deep) => {
        window.__deep = deep;
        Error.stackTraceLimit = 3 * deep;
      }, Number(process.env.STACK));
    await record(page);
    if (process.env.HOLDLOG) await watchHold(page);
    const DELAYS = (process.env.DELAYS || "20,60,120,220,400")
      .split(",")
      .map(Number);
    const delay =
      this_name === "F"
        ? Number(process.env.FDELAY || 50)
        : DELAYS[i % DELAYS.length];
    const fromEnd = () =>
      list(page, (l) =>
        Math.round(l.scrollHeight - l.scrollTop - l.clientHeight),
      );
    const start = await fromEnd();
    // AFTER=45,60: the delete comes that long after the jump's smooth write, however slow the machine is.
    const afters = process.env.AFTER?.split(",").map(Number);
    const after = afters?.[i % afters.length];
    // When the click and the delete really happened, on the page's clock.
    await page.evaluate(() => {
      const m = window.__mark;
      let begun;
      window.__begun = new Promise((r) => (begun = r));
      window.__mark = (x) => {
        if (/^scrollTo \S+ smooth/.test(x)) begun();
        if (x.startsWith("delete ")) window.__td = performance.now();
        m?.(x);
      };
      document.addEventListener(
        "click",
        () => {
          window.__tc = performance.now();
          window.__mark?.("click");
        },
        true,
      );
    });
    const quote = await page
      .locator(mid ? "#message-h-135" : "#message-h-150")
      .getByText(mid ? "Jump far up" : "Jump here please")
      .elementHandle();
    await page.evaluate(
      async ([quote, delay, id, deleteFirst, after, keepAll]) => {
        const { useChatStore } = await import("/src/stores/chat-store.ts");
        const click = () => {
          if (!quote.isConnected) window.__mark("THE QUOTE IS NOT IN THE DOM");
          quote.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              composed: true,
            }),
          );
        };
        const remove = () => {
          window.__mark("delete " + (keepAll ? "nothing" : id));
          // NODEL=1: the same click with no delete at all.
          if (keepAll) return;
          useChatStore.getState().dispatch({ type: "DELETE_MESSAGE", id });
        };
        const [one, two] = deleteFirst ? [remove, click] : [click, remove];
        one();
        if (after !== undefined) await window.__begun;
        await new Promise((r) => setTimeout(r, after ?? delay));
        two();
      },
      [
        quote,
        delay,
        hid(mid ? 148 : 125),
        this_name === "F",
        after,
        !!process.env.NODEL,
      ],
    );
    await wait(2500);
    const off = await list(
      page,
      (l, id) => {
        const el = document.getElementById(`message-${id}`);
        return el
          ? Math.round(
              el.getBoundingClientRect().top -
                l.getBoundingClientRect().top +
                el.offsetHeight / 2 -
                l.clientHeight / 2,
            )
          : "gone";
      },
      target,
    );
    // The frames after it: how far the target goes from where it ended.
    const drift =
      off === "gone"
        ? 0
        : await page.evaluate(
            (id) =>
              new Promise((done) => {
                const y = () =>
                  document
                    .getElementById(`message-${id}`)
                    ?.getBoundingClientRect().top;
                const first = y();
                let far = 0,
                  n = 0;
                const tick = () => {
                  const now = y();
                  far = Math.max(
                    far,
                    now === undefined ? 1e6 : Math.abs(now - first),
                  );
                  if (++n < 60) requestAnimationFrame(tick);
                  else done(far);
                };
                requestAnimationFrame(tick);
              }),
            target,
          );
    const end = await fromEnd();
    const real = await page.evaluate(() =>
      Math.round(window.__td - window.__tc),
    );
    const bad = off === "gone" || Math.abs(off) > 40 || drift > 0.5;
    const how = !bad
      ? ""
      : Math.abs(end - start) < 2
        ? " NEVER MOVED"
        : off === "gone" || Math.abs(off) > 40
          ? " STOPPED SHORT"
          : " MOVED AFTER";
    const log =
      bad || process.env.ALLLOG ? await page.evaluate(() => window.__f) : null;
    await context.close();
    return {
      bad,
      text: `after ${delay} (delete minus click ${real}${after === undefined ? "" : `, ${after} after the smooth write`}): ${off}, then ${drift.toFixed(2)}, from end ${start} -> ${end}${how}`,
      log,
    };
  },
  async F(browser, w, h, i) {
    return cases.B(browser, w, h, i, "F");
  },
  async B2(browser, w, h, i) {
    return cases.B(browser, w, h, i, "B2");
  },
  async Bmid(browser, w, h, i) {
    return cases.B(browser, w, h, i, "Bmid");
  },
  // Scrolled up, five rows above deleted one by one.
  async C(browser, w, h, i) {
    const { context, page } = await open(browser, PORT, w, h);
    await scrollUp(page, 1400);
    const a = await anchor(page);
    const n = Number(a.id.slice(-3));
    await page.evaluate((id) => (window.__a = id), a.id);
    await record(page);
    const at = () =>
      page.evaluate(
        (id) =>
          Math.round(
            document.getElementById(id).getBoundingClientRect().top -
              document
                .querySelector("[data-message-scroller]")
                .getBoundingClientRect().top,
          ),
        a.id,
      );
    const before = await at();
    const gap = GAPS[i % GAPS.length];
    await removeEach(
      page,
      [2, 3, 4, 5, 6].map((k) => hid(n - k)),
      gap,
    );
    await wait(900);
    const moved = (await at()) - before;
    const bad = Math.abs(moved) > 1;
    const log = bad ? await page.evaluate(() => window.__f) : null;
    await context.close();
    return { bad, text: `gap ${gap}: ${moved}`, log };
  },
};
// The four cases below: what the reader does during a jump or a load.
const middle = async (page) => {
  const box = await page
    .locator("[data-message-scroller]")
    .first()
    .boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
};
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
// The page's own marks: the click, each wheel with the place of the first whole row, each smooth write.
const marks = (page) =>
  page.evaluate(() => {
    const m = window.__mark;
    window.__smooth = 0;
    window.__wheels = [];
    window.__used = false;
    let quiet;
    window.__mark = (x) => {
      if (/^scrollTo \S+ smooth/.test(x)) window.__smooth++;
      m(x);
    };
    document.addEventListener(
      "click",
      () => {
        window.__tc = performance.now();
        window.__mark("click");
      },
      true,
    );
    // The longest step of the last three frames, for a list that glides.
    const steps = (window.__steps = [0, 0, 0]);
    let top = null;
    const step = () => {
      const now = document.querySelector("[data-message-scroller]")?.scrollTop;
      if (now !== undefined && top !== null) {
        steps.shift();
        steps.push(Math.abs(now - top));
      }
      top = now ?? null;
      window.__last = window.__first();
      requestAnimationFrame(step);
    };
    window.__first = () => {
      const l = document.querySelector("[data-message-scroller]");
      const top = l.getBoundingClientRect().top;
      const row = [...l.querySelectorAll('[id^="message-"]')]
        .map((el) => ({ id: el.id, y: el.getBoundingClientRect().top - top }))
        .sort((a, b) => a.y - b.y)
        .find((r) => r.y >= 0);
      return row ?? { id: "none", y: 0 };
    };
    step();
    document.addEventListener(
      "wheel",
      () => {
        // A browser may have moved the list before it tells of the wheel, so the last frame's place counts.
        const at = window.__last;
        const el = document.getElementById(at.id);
        // The list counts as in use until 150 ms after a turn, by a timer that a busy page keeps waiting.
        window.__used = true;
        clearTimeout(quiet);
        quiet = setTimeout(() => (window.__used = false), 150);
        window.__wheels.push({
          ...at,
          // And where that row is as the page hears of the wheel.
          here: el
            ? el.getBoundingClientRect().top -
              document
                .querySelector("[data-message-scroller]")
                .getBoundingClientRect().top
            : null,
          t: performance.now(),
          smooth: window.__smooth,
          step: Math.max(...steps),
        });
        window.__mark(`wheel, ${at.id} at ${Math.round(at.y)}`);
      },
      { capture: true, passive: true },
    );
  });
const yNow = (page, id) =>
  page.evaluate((id) => {
    const el = document.getElementById(id);
    return el
      ? el.getBoundingClientRect().top -
          document
            .querySelector("[data-message-scroller]")
            .getBoundingClientRect().top
      : null;
  }, id);
const finish = async ({ context, page }, bad, text) => {
  const log =
    bad || process.env.ALLLOG ? await page.evaluate(() => window.__f) : null;
  await context.close();
  return { bad, text, log };
};
// A second click on a reply while the first one's glide runs: it goes to the second message.
cases.J2 = async (browser, w, h, i) => {
  const c = await open(browser, PORT, w, h);
  const { page } = c;
  const back = i % 2 === 1;
  // Further up: from the end, to 125, then to 104. Back down: from the middle, to 104, then to 144.
  if (back) {
    for (let k = 0; k < 60; k++) {
      const y = await yNow(page, "message-h-126");
      if (y !== null && y > h / 4) break;
      await wheel(page, -100, 150);
    }
  } else {
    await store(page, reply(150, 125, "Jump up here"));
    await store(page, reply(151, 104, "Jump further up"));
  }
  await wait(900);
  await record(page);
  if (process.env.HOLDLOG) await watchHold(page);
  await marks(page);
  const quote = (n, text) =>
    page.locator(`#message-h-${n}`).getByText(text).elementHandle();
  const [one, two] = back
    ? [await quote(126, "Jump far up"), await quote(127, "Jump far down")]
    : [await quote(150, "Jump up here"), await quote(151, "Jump further up")];
  const px = 150;
  const how = await page.evaluate(
    ([one, two, px]) =>
      new Promise((done) => {
        const l = document.querySelector("[data-message-scroller]");
        const click = (el) =>
          el.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              composed: true,
            }),
          );
        const from = l.scrollTop;
        const t0 = performance.now();
        click(one);
        const tick = () => {
          const moved = Math.abs(l.scrollTop - from);
          if (moved < px) {
            if (performance.now() - t0 > 3000) return done("NO GLIDE");
            return requestAnimationFrame(tick);
          }
          if (!two.isConnected) return done("THE QUOTE IS NOT IN THE DOM");
          click(two);
          done(
            `second click after ${Math.round(performance.now() - t0)} ms and ${Math.round(moved)} px`,
          );
        };
        requestAnimationFrame(tick);
      }),
    [one, two, px],
  );
  await wait(3000);
  const { off, drift } = await centred(page, back ? hid(144) : hid(104));
  const bad =
    !how.startsWith("second click") ||
    off === "gone" ||
    Math.abs(off) > 40 ||
    drift > 0.5;
  return finish(
    c,
    bad,
    `${back ? "back down" : "further up"}, ${how}: ${off}, then ${drift.toFixed(2)}`,
  );
};
// A click on a reply far up, then one turn of the wheel: the reader stays where they were, give or take that turn.
cases.W = async (browser, w, h, i) => {
  const c = await open(browser, PORT, w, h);
  const { page } = c;
  const delay = [0, 30, 100][i % 3];
  const mid = i % 6 > 2;
  await store(page, reply(150, 104, "Jump here please"));
  await wait(900);
  if (mid) await wheel(page, -100, 900);
  await middle(page);
  await record(page);
  if (process.env.HOLDLOG) await watchHold(page);
  await marks(page);
  const quote = await page
    .locator("#message-h-150")
    .getByText("Jump here please")
    .elementHandle();
  await page.evaluate(
    ([quote, delay]) => {
      quote.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
      return new Promise((r) => (delay ? setTimeout(r, delay) : r()));
    },
    [quote, delay],
  );
  await page.mouse.wheel(0, -100);
  await wait(2500);
  const seen = await page.evaluate(() => ({
    wheel: window.__wheels[0],
    n: window.__wheels.length,
    tc: window.__tc,
  }));
  const at = seen.wheel;
  const y = at && (await yNow(page, at.id));
  // From the last frame before the wheel. A glide may have moved on since, so there from where the wheel found it.
  const from = at?.smooth ? at.here : at?.y;
  const moved =
    !at || y === null || from === null ? "gone" : Math.round(y - from);
  // Less than the turn is a turn undone. A glide may have had the turn in it before the page heard of it.
  const bad = moved === "gone" || moved < (at.smooth ? -40 : 60) || moved > 140;
  return finish(
    c,
    bad,
    `${mid ? "above the end" : "at the end"}, wheel asked ${delay}, came ${at ? Math.round(at.t - seen.tc) : "never"} ms after the click, jump ${at?.smooth ? "GLIDING" : "not started"}: the row went ${moved} px`,
  );
};
// As W, but the wheel is sent once the jump's rows are in the page and before the page has measured them. The page is
// held busy for 100 ms from there, as a slow device is. The page cannot tell of its rows while it is busy, so the wheel is
// sent by the time they took in the runs before. A run that missed its moment is tried again, six times at most.
// WG: nothing held busy, and the wheel comes once the jump's glide has moved the list by 150 px.
cases.WL = (browser, w, h, i) => late(browser, w, h, i, false);
cases.WG = (browser, w, h, i) => late(browser, w, h, i, true);
const late = async (browser, w, h, i, glide) => {
  const c = await open(browser, PORT, w, h);
  const { page } = c;
  const mid = i % 2 === 1;
  await store(page, reply(150, 104, "Jump here please"));
  await wait(900);
  if (mid) await wheel(page, -100, 900);
  await middle(page);
  let tell;
  const there = new Promise((r) => (tell = r));
  await page.exposeFunction("__now", () => tell(true));
  await record(page);
  if (process.env.HOLDLOG) await watchHold(page);
  await marks(page);
  const quote = await page
    .locator("#message-h-150")
    .getByText("Jump here please")
    .elementHandle();
  const at0 = await page.evaluate(
    ([quote, glide]) => {
      const l = document.querySelector("[data-message-scroller]");
      const count = () => l.querySelectorAll("[data-row-id]").length;
      const before = count();
      // Which row grows, and where it lay in the view before: its own height, and the room virtua gives it.
      let last = new Map();
      const sizes = () => {
        const top = l.getBoundingClientRect().top;
        const now = [...l.querySelectorAll("[data-row-id]")]
          .map((el) => ({
            id: el.dataset.rowId,
            r: el.getBoundingClientRect(),
          }))
          .sort((a, b) => a.r.top - b.r.top)
          .map(({ id, r }, k, all) => ({
            id,
            top: Math.round(r.top - top),
            bottom: Math.round(r.bottom - top),
            own: Math.round(r.height),
            room: all[k + 1] ? Math.round(all[k + 1].r.top - r.top) : null,
          }));
        for (const one of now) {
          const was = last.get(one.id);
          if (!was) continue;
          const own = one.own - was.own;
          const room = was.room === null || !one.room ? 0 : one.room - was.room;
          if (Math.abs(own) > 60 || Math.abs(room) > 60)
            window.__mark(
              `GREW ${one.id}: own ${was.own} -> ${one.own}, room ${was.room} -> ${one.room}, was at ${was.top} to ${was.bottom} of 0 to ${l.clientHeight}, now at ${one.top} to ${one.bottom}`,
            );
        }
        last = new Map(now.map((one) => [one.id, one]));
        requestAnimationFrame(sizes);
      };
      const seen = new MutationObserver(() => {
        if (count() < before + 20) return;
        seen.disconnect();
        window.__in = performance.now();
        window.__took = Date.now() - when;
        window.__mark(`the jump's rows are in${glide ? "" : ", page busy"}`);
        sizes();
        if (glide) return;
        while (performance.now() - window.__in < 100);
        window.__mark("page free");
      });
      seen.observe(l, { childList: true, subtree: true });
      const when = Date.now() + 300;
      setTimeout(() => {
        quote.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
        if (!glide) return;
        let from = null;
        const tick = () => {
          if (window.__smooth && from === null) from = l.scrollTop;
          if (from !== null && Math.abs(l.scrollTop - from) >= 150)
            return window.__now();
          requestAnimationFrame(tick);
        };
        tick();
      }, 300);
      return when;
    },
    [quote, glide],
  );
  if (glide) await Promise.race([there, wait(4000)]);
  else await wait(Math.max(0, at0 + late.took + 40 - Date.now()));
  await page.mouse.wheel(0, -100);
  await wait(3000);
  const seen = await page.evaluate(() => ({
    wheel: window.__wheels[0],
    rows: window.__in ?? null,
    took: window.__took,
  }));
  if (seen.took) late.took = seen.took;
  const at = seen.wheel;
  const hit =
    !!at && seen.rows !== null && at.t >= seen.rows && at.smooth > 0 === glide;
  const key = `${engineName} ${glide} ${i}`;
  const tries = (late.tries[key] = (late.tries[key] ?? 0) + 1);
  const text = `${mid ? "above the end" : "at the end"}, wheel ${at && seen.rows !== null ? Math.round(at.t - seen.rows) : "never"} ms after the rows, jump ${at?.smooth ? "GLIDING" : "not started"}`;
  if (!hit && tries < 6) {
    await c.context.close();
    console.log(`  missed: ${text}`);
    return late(browser, w, h, i, glide);
  }
  const y = at && (await yNow(page, at.id));
  const from = glide ? at?.here : at?.y;
  const moved =
    !at || y === null || from === null ? "gone" : Math.round(y - from);
  // Where the jump would have ended, and where the list is.
  const { off } = await centred(page, hid(104));
  const arrived = off !== "gone" && Math.abs(off) <= 140;
  const st = await page.evaluate(() =>
    Math.round(document.querySelector("[data-message-scroller]").scrollTop),
  );
  // Into a glide: bad is only a jump that runs on to its target. Before it: as in W.
  const bad =
    hit && (glide ? arrived : moved === "gone" || moved < 60 || moved > 140);
  return finish(
    c,
    bad,
    `${hit ? "" : "VOID "}${text}, try ${tries}: the row went ${moved} px, ${arrived ? "THE JUMP RAN ON to its target" : "not at the target"}, list at ${st}`,
  );
};
late.tries = {};
late.took = 150;
// A channel opened at the saved place, and the wheel turned in the first frames, before the opening is over.
// The page is held busy for 90 ms after the first frame with rows, as a slow device is; the wheel is sent into that.
// A run whose wheel came later is void and tried again with a new page, four times at most.
cases.SP = async (browser, w, h, i) => {
  const c = await open(browser, PORT, w, h);
  const { page } = c;
  await scrollUp(page, 1400);
  const away = async () => {
    await store(page, { type: "SET_ACTIVE_CHANNEL", channelId: "ch-random" });
    await page
      .locator('[id^="message-r-"]')
      .first()
      .waitFor({ state: "attached", timeout: 8000 });
    await wait(900);
  };
  // Back in the channel: the page says at once when it will switch, and later when its rows were first drawn.
  const back = (busy) =>
    page.evaluate(
      async ([busy]) => {
        const { useChatStore } = await import("/src/stores/chat-store.ts");
        const at = Date.now() + 300;
        const w = (window.__open = { shown: null, scrolled: null });
        setTimeout(() => {
          const seen = new MutationObserver(() => {
            if (!document.querySelector('[id^="message-h-"]')) return;
            seen.disconnect();
            // The list is a new element: its own log, from its first rows on.
            window.__record();
            document
              .querySelector("[data-message-scroller]")
              .addEventListener("scroll", () => {
                w.scrolled ??= performance.now();
              });
            requestAnimationFrame(() => {
              const after = new MessageChannel();
              after.port1.onmessage = () => {
                w.shown = performance.now();
                w.took = Date.now() - at;
                window.__mark("rows drawn, page busy");
                while (performance.now() - w.shown < busy);
                window.__mark("page free");
              };
              after.port2.postMessage(0);
            });
          });
          seen.observe(document.body, { childList: true, subtree: true });
          useChatStore
            .getState()
            .dispatch({ type: "SET_ACTIVE_CHANNEL", channelId: "ch-general" });
        }, 300);
        return at;
      },
      [busy],
    );
  await away();
  await record(page);
  if (process.env.HOLDLOG) await watchHold(page);
  await marks(page);
  // The 0 keeps playwright from calling it.
  await page.evaluate(`window.__record = ${recorder}; 0`);
  // Once for the time it takes.
  await back(0);
  await wait(2500);
  const took = await page.evaluate(() => window.__open.took ?? 100);
  await away();
  const saved = await page.evaluate(
    async () =>
      (await import("/src/stores/chat-store.ts")).useChatStore.getState()
        .scrollPositions["ch-general"] ?? null,
  );
  await page.evaluate((id) => (window.__a = `message-${id}`), saved);
  await middle(page);
  const dy = i % 2 ? 100 : -100;
  const at = await back(90);
  await wait(Math.max(0, at + took + 30 - Date.now()));
  await page.mouse.wheel(0, dy);
  await wait(3000);
  const seen = await page.evaluate(() => ({
    wheel: window.__wheels[0],
    ...window.__open,
  }));
  // The first scroll event comes in the very frame that first draws the rows, so no wheel can come before it. In time
  // is a wheel that came while the page was busy, or in the frames right after.
  const hit =
    !!seen.wheel &&
    seen.shown !== null &&
    seen.wheel.t >= seen.shown &&
    seen.wheel.t <= seen.shown + 160;
  const tries = (cases.SP.tries[i] = (cases.SP.tries[i] ?? 0) + 1);
  const ms = (t) =>
    t === null || t === undefined ? "never" : Math.round(t - seen.shown);
  const text = `saved ${saved}, wheel ${dy} came ${ms(seen.wheel?.t)} ms after the rows were drawn, the first scroll event ${ms(seen.scrolled)}`;
  if (!hit && tries < 4) {
    await c.context.close();
    console.log(`  missed: ${text}`);
    return cases.SP(browser, w, h, i);
  }
  const y = await yNow(page, `message-${saved}`);
  const place = y === null ? "gone" : Math.round(y);
  // As far as the turn, no more and no less: less is a turn undone.
  const off = place === "gone" ? null : place + dy;
  const bad =
    !saved ||
    saved === "BOTTOM" ||
    (hit && (off === null || Math.abs(off) > 40));
  const how =
    hit && off !== null && Math.abs(off - dy) <= 40 ? " WHEEL LOST" : "";
  return finish(
    c,
    bad,
    `${hit ? "" : "VOID "}${text}, try ${tries}: the saved row at ${place}${how}`,
  );
};
cases.SP.tries = {};
// Older messages opened by a jump; the last newer page comes in while the wheel turns, or just after it.
cases.NP = async (browser, w, h, i) => {
  const c = await open(browser, PORT, w, h, { total: 80, serveAfter: true });
  const { page, net } = c;
  net.holdNewer = true;
  await page.locator("#message-h-079").getByText("Message number 5.").click();
  await page.locator("#message-h-005").waitFor({ timeout: 8000 });
  await wait(1200);
  await middle(page);
  // To the end of what is loaded; the page there is asked for and held back.
  for (let k = 0; k < 40 && !(net.releaseNewer && (await end(page)) < 1); k++) {
    await page.mouse.wheel(0, 350);
    await wait(200);
  }
  await wait(600);
  const before = await end(page);
  await record(page);
  if (process.env.HOLDLOG) await watchHold(page);
  await marks(page);
  const on = i % 2 === 0;
  const last = "message-h-029";
  await page.evaluate((id) => {
    window.__a = id;
    // "Jump to present" goes in the commit that says the end is the present.
    const there = () =>
      [...document.querySelectorAll("button")].some((b) =>
        b.textContent.includes("Jump to present"),
      );
    window.__button = there();
    const gone = new MutationObserver(() => {
      if (there()) return;
      gone.disconnect();
      window.__present = performance.now();
      window.__inUse = window.__used;
      window.__mark("not detached any more");
    });
    gone.observe(document.body, { childList: true, subtree: true });
  }, last);
  for (let k = 0; k < 4; k++) {
    await page.mouse.wheel(0, 30);
    await wait(40);
  }
  const y0 = await yNow(page, last);
  const wheels = await page.evaluate(() => window.__wheels.length);
  const asked = !!net.releaseNewer;
  net.releaseNewer?.();
  for (let k = 0; on && k < 8; k++) {
    await wait(40);
    await page.mouse.wheel(0, 30);
  }
  await wait(1500);
  const rows = await page.evaluate(
    async () =>
      (await import("/src/stores/chat-store.ts")).useChatStore.getState()
        .messages.length,
  );
  const y = await yNow(page, last);
  const moved = y === null || y0 === null ? "gone" : Math.round(y - y0);
  const left = await end(page);
  const most = on ? 240 : 0;
  const when = await page.evaluate(() => {
    const t = window.__wheels.map((one) => one.t);
    const p = window.__present;
    return {
      button: window.__button,
      used: window.__inUse,
      since:
        p === undefined
          ? null
          : Math.round(p - Math.max(...t.filter((one) => one <= p))),
      later: t.filter((one) => one > p).length,
    };
  });
  // In time is a page drawn before the timer of the last turn has run, however long the drawing took.
  const hit = when.since !== null && when.used;
  const bad =
    !asked ||
    !when.button ||
    when.since === null ||
    before > 1 ||
    rows !== 80 ||
    (hit &&
      (moved === "gone" || moved > 40 || moved < -most - 40 || left < 500));
  return finish(
    c,
    bad,
    `${hit ? "" : "VOID "}${on ? "wheel turning on" : "wheel just turned"} (${wheels} turns before the page), the present ${when.since} ms after a turn, list ${when.used ? "still in use" : "at rest"}, and ${when.later} more after it, started ${before} from the loaded end, ${rows} messages: the old last row went ${moved}, now ${left} from the end`,
  );
};
// A jump stopped by the wheel before it starts, then at once the way to the present: it arrives at the end.
// In turn by the button, in older messages, and by a message of the reader's own.
cases.P = async (browser, w, h, i) => {
  const own = i % 2 === 1;
  const c = await open(browser, PORT, w, h, own ? {} : { total: 80 });
  const { page } = c;
  if (own) await store(page, reply(150, 104, "Jump here please"));
  else {
    await page.locator("#message-h-079").getByText("Message number 5.").click();
    await page.locator("#message-h-005").waitFor({ timeout: 8000 });
    await wait(1200);
    for (let k = 0; k < 40 && (await end(page)) > 200; k++)
      await wheel(page, 200, 200);
  }
  await wait(900);
  await middle(page);
  await record(page);
  if (process.env.HOLDLOG) await watchHold(page);
  await marks(page);
  const quote = await page
    .locator(own ? "#message-h-150" : "#message-h-028")
    .getByText(own ? "Jump here please" : "Jump up there")
    .elementHandle();
  // The present is asked for in the task after the wheel.
  await page.evaluate(
    ([quote, mine]) => {
      document.addEventListener(
        "wheel",
        () =>
          setTimeout(async () => {
            window.__before = window.__smooth;
            window.__mark("to the present");
            if (mine) {
              const { useChatStore } =
                await import("/src/stores/chat-store.ts");
              useChatStore.getState().dispatch(mine);
            } else
              [...document.querySelectorAll("button")]
                .find((b) => b.textContent.includes("Jump to present"))
                .click();
          }, 0),
        { once: true, passive: true },
      );
      quote.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    },
    [
      quote,
      own
        ? extra(151, "Here I am", {
            author_id: "u-me",
            author: { id: "u-me", username: "robin", display_name: "Robin" },
          })
        : null,
    ],
  );
  await page.mouse.wheel(0, -100);
  await wait(3000);
  const left = await end(page);
  const newest = await tail(page);
  const glided = await page.evaluate(() => window.__before);
  const id = own ? hid(151) : hid(79);
  // A jump that had begun is the other case; the end is to be reached all the same.
  return finish(
    c,
    left > 1 || newest.id !== id || glided === undefined,
    `${own ? "own message" : "button"}, jump ${glided ? "gliding" : "not started"} at the wheel: ${left} from the end, last row ${newest.id}`,
  );
};
// 60 px above the end, a row gets shorter by more than that, so the browser takes the list to its end; the next
// message is followed.
cases.CL = async (browser, w, h, i) => {
  const c = await open(browser, PORT, w, h);
  const { page } = c;
  const long = Array.from({ length: 10 }, (_, k) => `line ${k + 1}`).join("\n");
  await store(page, extra(150, "Here it is"));
  await store(page, extra(151, long));
  await store(page, extra(152, "And this"));
  await wait(900);
  await wheel(page, -60, 900);
  const before = await end(page);
  await record(page);
  if (process.env.HOLDLOG) await watchHold(page);
  await store(page, {
    type: "UPDATE_MESSAGE",
    id: hid(151),
    content: "short now",
  });
  await wait([100, 400, 900][i % 3]);
  const clamped = await end(page);
  await store(page, extra(153, "A new one"));
  await wait(1200);
  const left = await end(page);
  return finish(
    c,
    before < 40 || before > 110 || clamped > 1 || left > 1,
    `${before} from the end, ${clamped} once the row was shorter, ${left} after the next message`,
  );
};
// A long series of single deletes above a reader who has scrolled up.
const COUNT = Number(process.env.COUNT || 5);
const yOf = (page, id) =>
  page.evaluate(
    (id) =>
      Math.round(
        document.getElementById(id).getBoundingClientRect().top -
          document
            .querySelector("[data-message-scroller]")
            .getBoundingClientRect().top,
      ),
    id,
  );
const up = async (page, engine) => {
  await scrollUp(page, 1400);
  const a = await anchor(page);
  const n = Number(a.id.slice(-3));
  await page.evaluate(() => (window.__slow = true));
  return {
    a,
    ids: Array.from({ length: COUNT }, (_, k) => hid(n - 2 - k)),
    before: await yOf(page, a.id),
  };
};
// Sample in a ResizeObserver made after the list's own: what that frame paints.
const painted = async (page, id) => {
  await page.evaluate((id) => {
    const w = (window.__p = { worst: 0, frames: 0, log: [], on: true });
    const l = document.querySelector("[data-message-scroller]");
    const y = () => {
      const el = document.getElementById(id);
      return el
        ? el.getBoundingClientRect().top - l.getBoundingClientRect().top
        : null;
    };
    const start = y();
    w.start = `y ${Math.round(start)} st ${Math.round(l.scrollTop)} at ${Math.round(performance.now() - (window.__in || 0))}ms`;
    const dummy = document.body.appendChild(document.createElement("div"));
    dummy.style.cssText = "position:fixed;left:-9px;top:0;height:1px;width:1px";
    let n = 0;
    new ResizeObserver(() => {
      const v = y();
      if (v === null) return;
      const d = v - start;
      w.frames++;
      if (Math.abs(d) > Math.abs(w.worst)) w.worst = d;
      if (Math.abs(d) >= 0.5)
        w.log.push(
          `f${w.frames} ${d.toFixed(2)} st ${l.scrollTop.toFixed(2)} sh ${l.scrollHeight}`,
        );
    }).observe(dummy);
    const tick = () => {
      dummy.style.width = `${1 + (n++ % 2)}px`;
      if (w.on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, id);
  return () =>
    page.evaluate(() => {
      window.__p.on = false;
      return window.__p;
    });
};
// What each painted frame shows, judged against the last: the row that ends a third of the way
// down, out of place or not there, and any part of the list with no row on it.
const shown = async (page) => {
  await page.evaluate(() => {
    const w = (window.__s = { all: [], on: true });
    const l = document.querySelector("[data-message-scroller]");
    const dummy = document.body.appendChild(document.createElement("div"));
    dummy.style.cssText = "position:fixed;left:-9px;top:0;height:1px;width:1px";
    let n = 0;
    new ResizeObserver(() => {
      if (!w.on) return;
      const t = l.getBoundingClientRect().top,
        h = l.clientHeight,
        rows = {},
        spans = [];
      for (const r of l.querySelectorAll('[id^="message-"]')) {
        const b = r.getBoundingClientRect();
        rows[r.id.slice(8)] = b.top - t;
        spans.push([Math.max(b.top - t, 0), Math.min(b.bottom - t, h)]);
      }
      let seen = 0,
        at = 0;
      for (const [from, to] of spans.sort((x, y) => x[0] - y[0])) {
        if (to > Math.max(from, at)) {
          seen += to - Math.max(from, at);
          at = to;
        }
      }
      w.all.push({ rows, blank: h - seen, h });
      const first = Object.entries(rows)
        .sort((a, b) => a[1] - b[1])
        .find(([, y]) => y >= 0);
      window.__mark?.(
        `painted blank ${Math.round(h - seen)} first ${first?.[0]} ${Math.round(first?.[1])}`,
      );
    }).observe(dummy);
    const tick = () => {
      dummy.style.width = `${1 + (n++ % 2)}px`;
      if (w.on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return () =>
    page.evaluate(() => {
      const w = window.__s;
      w.on = false;
      const last = w.all.at(-1);
      const [id, y] =
        Object.entries(last.rows)
          .sort((a, b) => a[1] - b[1])
          .find(([, y]) => y >= last.h / 3) ?? Object.entries(last.rows).at(-1);
      let off = 0,
        gone = 0,
        worst = 0,
        blank = 0;
      for (const f of w.all) {
        const there = f.rows[id];
        const d = there === undefined ? null : there - y;
        if (d === null) gone++;
        else if (Math.abs(d) > worst) worst = Math.abs(d);
        if (d === null || Math.abs(d) >= 0.5) off++;
        if (f.blank - last.blank > blank) blank = f.blank - last.blank;
      }
      return { off, gone, worst, blank, total: w.all.length };
    });
};
cases.S = async (browser, w, h, i) => {
  const { context, page } = await open(browser, PORT, w, h);
  const { a, ids, before } = await up(page);
  const gap = GAPS[i % GAPS.length];
  const raw = () =>
    page.evaluate(
      (id) =>
        document.getElementById(id).getBoundingClientRect().top -
        document
          .querySelector("[data-message-scroller]")
          .getBoundingClientRect().top,
      a.id,
    );
  const y0 = await raw();
  const top0 = await list(page, (l) => l.scrollTop);
  const dpr = process.env.DSF ? await page.evaluate(() => devicePixelRatio) : 1;
  const stop = await painted(page, a.id);
  if (process.env.DEBUG) {
    await page.evaluate(
      ([id, fine]) => {
        window.__a = id;
        window.__traceRows = fine;
      },
      [a.id, Boolean(process.env.TRACE_ROWS)],
    );
    await record(page);
  }
  await removeEach(page, ids, gap);
  await wait(1500);
  const seen = await stop();
  const y1 = await raw();
  // Unrounded: rows have fractional heights, and 141.6 -> 141.3 is not a pixel.
  const moved = y1 - y0;
  const log =
    process.env.DEBUG && (process.env.TRACE_ROWS || Math.abs(moved) >= 0.5)
      ? await page.evaluate(() => window.__f)
      : null;
  await context.close();
  return {
    bad: Math.round(Math.abs(moved) * 1000) / 1000 > 0.5,
    off: Math.abs(moved),
    text: `gap ${gap}: ${moved.toFixed(2)} (${y0.toFixed(2)} -> ${y1.toFixed(2)}, from top ${top0.toFixed(2)})`,
    log,
    seen: `${seen.worst.toFixed(2)}`,
    frames: seen.log,
    dpr,
  };
};
// The reader scrolls in the middle of a series of deletes above what they see: they must end up
// exactly where their own scroll takes them when nothing is deleted. READER=wheel|key|bar
cases.T = async (browser, w, h, i) => {
  const gap = GAPS[i % GAPS.length];
  const how = process.env.READER || "wheel";
  const run = async (count) => {
    const { context, page } = await open(browser, PORT, w, h);
    const { a } = await up(page);
    const n = Number(a.id.slice(-3));
    // Above what the reader will see after their own scroll (PageUp goes furthest).
    // WHERE=below: rows under the anchor, in view. WHERE=near: the ones just above it, which scroll into view.
    const where = process.env.WHERE;
    const ids = Array.from({ length: count }, (_, k) =>
      hid(
        where === "below"
          ? n + 1 + k
          : n - (where === "near" ? 1 : how === "key" ? 16 : 9) - k,
      ),
    );
    const box = await page
      .locator("[data-message-scroller]")
      .first()
      .boundingBox();
    if (how === "key")
      await page.mouse.click(box.x + 6, box.y + box.height / 2);
    if (process.env.DEBUG && count) {
      await page.evaluate((id) => (window.__a = id), a.id);
      await record(page);
      await list(page, (l) => {
        for (const t of ["wheel", "pointerdown", "pointerup"])
          l.addEventListener(
            t,
            () =>
              window.__mark(
                `${t} st ${Math.round(l.scrollTop)} y ${Math.round(document.getElementById(window.__a).getBoundingClientRect().top - l.getBoundingClientRect().top)}`,
              ),
            { capture: true, passive: true },
          );
      });
    }
    // LIGHT=1: what script moves the list, so the rest of the movement is the reader's own.
    if (process.env.LIGHT && count)
      await list(page, (l) => {
        window.__by = 0;
        window.__writes = [];
        const t0 = performance.now();
        const counted = (what, run) => {
          const from = l.scrollTop;
          run();
          window.__by += l.scrollTop - from;
          if (l.scrollTop !== from || what.startsWith("scroll"))
            window.__writes.push(
              `${Math.round(performance.now() - t0)}ms ${what} moved ${Math.round(l.scrollTop - from)}`,
            );
        };
        const prop = Object.getOwnPropertyDescriptor(
          Element.prototype,
          "scrollTop",
        );
        Object.defineProperty(l, "scrollTop", {
          configurable: true,
          get() {
            return prop.get.call(this);
          },
          set(v) {
            counted("set", () => prop.set.call(this, v));
          },
        });
        for (const name of ["scrollTo", "scrollBy"]) {
          const real = l[name];
          l[name] = function (...a) {
            counted(`${name} ${Math.round(a[0]?.top ?? 0)}`, () =>
              real.apply(this, a),
            );
          };
        }
        addEventListener(
          "wheel",
          () =>
            window.__writes.push(
              `${Math.round(performance.now() - t0)}ms WHEEL`,
            ),
          { capture: true, passive: true },
        );
        window.__from = l.scrollTop;
      });
    const series = removeEach(page, ids, gap);
    await wait(gap * 1.5);
    const y0 = await yOf(page, a.id);
    const raw0 = await page.evaluate(
      (id) => document.getElementById(id).getBoundingClientRect().top,
      a.id,
    );
    await page.evaluate(() =>
      addEventListener(
        "keydown",
        () => (window.__in = performance.now()),
        true,
      ),
    );
    if (how === "wheel") {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -200);
    } else if (how === "key") await page.keyboard.press("PageUp");
    else {
      const at = await list(page, (l) => ({
        thumb:
          ((l.scrollTop + l.clientHeight / 2) / l.scrollHeight) *
          l.clientHeight,
        bar: l.offsetWidth - l.clientWidth,
      }));
      if (!at.bar) {
        await series;
        await context.close();
        return "no scrollbar";
      }
      await page.mouse.move(box.x + box.width - at.bar / 2, box.y + at.thumb);
      await page.mouse.down();
      await page.mouse.move(
        box.x + box.width - at.bar / 2,
        box.y + at.thumb - 30,
        { steps: 4 },
      );
      await page.mouse.up();
    }
    // Once the reader has finished, nothing may move what they see, though deletes keep arriving.
    await wait(350);
    const stop = await shown(page);
    await series;
    await wait(1500);
    const after = await stop();

    const went = await page.evaluate(
      ([id, was]) => {
        const el = document.getElementById(id);
        return el ? el.getBoundingClientRect().top - was : null;
      },
      [a.id, raw0],
    );
    if (
      process.env.DEBUG &&
      count &&
      !window_dumped &&
      Math.abs(
        went - (await controls[`${how} ${engineName} ${w}x${h}`]).went,
      ) >= Number(process.env.DUMPAT || 1)
    ) {
      window_dumped = true;
      console.log((await page.evaluate(() => window.__f)).join("\n"));
    }
    if (process.env.DEBUG === "2" && count && !window_dumped) {
      window_dumped = true;
      console.log((await page.evaluate(() => window.__f)).join("\n"));
    }
    if (
      process.env.LIGHT &&
      count &&
      went !== null &&
      Math.abs(
        went - (await controls[`${how} ${engineName} ${w}x${h}`]).went,
      ) >= 1
    ) {
      const own = await list(page, (l) =>
        Math.round(l.scrollTop - window.__from - window.__by),
      );
      console.log(
        `  MISS ${engineName} ${w}x${h} gap ${gap}: ended ${Math.round(went - (await controls[`${how} ${engineName} ${w}x${h}`]).went)}px off; reader's own scroll ${own}px; ${(await page.evaluate(() => window.__writes.join(", "))).slice(0, 700)}`,
      );
    }
    // Does a wrong place put itself right once the deletes are over?
    await wait(4000);
    // The message at the top of what the reader sees.
    const top = await list(page, (l) => {
      const t = l.getBoundingClientRect().top;
      return (
        [...l.querySelectorAll('[id^="message-"]')].find(
          (x) => x.getBoundingClientRect().bottom > t + 1,
        )?.id ?? "none"
      );
    });
    const later = await page.evaluate(
      ([id, was]) => {
        const el = document.getElementById(id);
        return el ? el.getBoundingClientRect().top - was : null;
      },
      [a.id, raw0],
    );
    if (
      process.env.DEBUG &&
      count &&
      !window_dumped &&
      went !== null &&
      Math.abs(
        went - (await controls[`${how} ${engineName} ${w}x${h}`]).went,
      ) >= Number(process.env.DUMPAT || 1)
    ) {
      window_dumped = true;
      console.log((await page.evaluate(() => window.__f)).join("\n"));
    }
    await context.close();
    return {
      went,
      later,
      top,
      off: after.off,
      gone: after.gone,
      worst: after.worst,
      blank: after.blank,
    };
  };
  const key = `${how} ${engineName} ${w}x${h}`;
  controls[key] ??= run(0);
  const want = await controls[key];
  const got = await run(COUNT);
  if (typeof got === "string" || typeof want === "string")
    return { bad: true, text: `${got} / ${want}` };
  // A thumb drag sets an absolute position: where it ends with rows going is compared between builds too.
  const end =
    got.went === null || got.went === undefined ? null : got.went - want.went;
  const later =
    got.later === null || got.later === undefined
      ? null
      : got.later - want.went;
  const wrong = end === null || Math.abs(end) >= 1;
  return {
    bad: want.went < 20 || wrong || got.off > 0,
    t: {
      gap,
      wrong,
      end,
      later,
      row: got.top === want.top,
      off: got.off,
      gone: got.gone,
      worst: got.worst,
      blank: got.blank,
      coff: want.off,
    },
    scrolled: got.went ?? undefined,
    text: `gap ${gap}: end off ${end === null ? "gone" : Math.round(end)} (4 s later ${later === null ? "gone" : Math.round(later)}), frames off ${got.off} (row missing ${got.gone}) up to ${got.worst.toFixed(0)} px, blank up to ${got.blank.toFixed(0)} px; control frames off ${want.off}`,
  };
};
const controls = {};
let window_dumped = false;
let paintDumped = false;
// At the end, the reader wheels up in the middle of the series: they stay away from it.
cases.D = async (browser, w, h, i) => {
  const { context, page } = await open(browser, PORT, w, h);
  const gap = GAPS[i % GAPS.length];
  await page.evaluate(() => (window.__slow = true));
  const series = removeEach(
    page,
    Array.from({ length: COUNT }, (_, k) => hid(146 - k)),
    gap,
  );
  await wait(gap * 1.5);
  await wheel(page, -300, 0);
  await series;
  await wait(900);
  const first = await end(page);
  await store(page, extra(150, "After the delete"));
  await wait(900);
  const second = await end(page);
  await context.close();
  return {
    bad: first < 250 || second < first,
    text: `gap ${gap}: ${first}/${second}`,
  };
};
// At the end through a long series, then someone sends one.
cases.E = async (browser, w, h, i) => {
  const { context, page } = await open(browser, PORT, w, h);
  const gap = GAPS[i % GAPS.length];
  await page.evaluate(() => (window.__slow = true));
  await removeEach(
    page,
    Array.from({ length: COUNT }, (_, k) => hid(146 - k)),
    gap,
  );
  await wait(1500);
  const first = await end(page);
  await store(page, extra(150, "After the delete"));
  await wait(1200);
  const second = await end(page);
  await context.close();
  return {
    bad: first !== 0 || second !== 0,
    text: `gap ${gap}: ${first}/${second}`,
  };
};
// At the end, h-125 goes and the far reply at the bottom is clicked; just after the jump's ask, older rows load
// (older) or its target goes (gone). STALL ms of the main thread are blocked, 30 ms after the click; 0: none.
// The ask is early where virtua ended no scroll between the delete and it, the component test's own measure.
// MID frames: the rows change that many frames after the first smooth write following the ask, not after the ask.
// above (MID only): a tall row above the view goes. Each MID run then gets one wheel notch up, for what virtua set aside,
// and a jump to the newest message.
// wheel (MID only): as gone, but mid-glide, 600 px or more from the end, the reader turns a real wheel notch up first,
// and the target goes in that wheel event's own frame. Bad is a list that goes back toward the end: a script write
// after the target went that takes it nearer to the end and the row in the middle of the view up, or a rest more than
// 200 px nearer to it than where the notch found it. Nearness is the distance to the end: a write that makes up for rows
// above changing height keeps it. It also changes with rows below, so the row on screen decides. Both are printed.
// Quiet: 600 ms with the same place and height, not before 1.5 s; 8 s at most.
const settled = (page) =>
  page.evaluate(
    () =>
      new Promise((done) => {
        const t0 = performance.now();
        let since = t0,
          was = "";
        const tick = () => {
          const l = document.querySelector("[data-message-scroller]");
          const now = performance.now();
          const is = `${l.scrollTop} ${l.scrollHeight}`;
          if (is !== was) [was, since] = [is, now];
          if (now - t0 > 1500 && now - since > 600) done(true);
          else if (now - t0 > 8000) done(false);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
// One notch of 100 px up with the pointer over the list: how far the row under the middle of the view then moved.
// The list's own request for older rows stays unanswered (net.hold).
const notched = async (page) => {
  const look = (id) =>
    page.evaluate((id) => {
      const l = document.querySelector("[data-message-scroller]");
      const box = l.getBoundingClientRect();
      const rows = [...l.querySelectorAll("[data-row-id]")]
        .map((el) => ({ id: el.dataset.rowId, r: el.getBoundingClientRect() }))
        .sort((a, b) => a.r.top - b.r.top);
      const view = rows.filter(
        ({ r }) => r.bottom > box.top + 1 && r.top < box.bottom - 1,
      );
      const middle = box.top + box.height / 2;
      const row = id
        ? rows.find((x) => x.id === id)
        : (view.find(({ r }) => r.bottom > middle) ?? view[0]);
      return {
        id: row?.id,
        y: row ? row.r.top - box.top : null,
        first: view[0]?.id,
        st: l.scrollTop,
        at: [box.left + box.width / 2, middle],
      };
    }, id);
  const before = await look();
  await page.mouse.move(...before.at);
  await page.evaluate(() => window.__mark("notch"));
  await page.mouse.wheel(0, -100);
  const quiet = await settled(page);
  const after = await look(before.id);
  const writes = await page.evaluate(() =>
    window.__f
      .slice(window.__f.findLastIndex((x) => / notch$/.test(x)) + 1)
      .filter((x) => /^\d+ (scrollTo|scrollBy|set) /.test(x))
      .map((x) => x.split(" <- ")[0].replace(/^\d+ /, "")),
  );
  const moved =
    after.y === null || before.y === null ? null : after.y - before.y;
  const scrolled = after.st - before.st;
  // Should have moved 100 down. A row no longer drawn is judged by scrollTop.
  const off = Math.round((moved ?? -scrolled) - 100);
  return [
    `notch off ${off} px`,
    ...(Math.abs(off) > 40 ? ["notch JUMP"] : []),
    moved === null
      ? `row ${before.id} left the drawn range (judged by scrollTop), first in view ${before.first} -> ${after.first}`
      : `row ${before.id} moved ${Math.round(moved)} of 100`,
    `scrollTop ${Math.round(scrolled)}`,
    `script writes after the notch: ${writes.join("; ") || "none"}`,
    ...(quiet ? [] : ["NOT QUIET after the notch"]),
  ].join(", ");
};
// The rows as drawn: the largest hole and overlap between neighbours on screen, and the hole left above the first
// or below the last row. Rows lie back to back, so more than the list shows at rest is wrong.
const seams = (page) =>
  page.evaluate(() => {
    const l = document.querySelector("[data-message-scroller]");
    const box = l.getBoundingClientRect();
    const items = [...l.querySelectorAll("[data-row-id]")]
      .map((row) => ({
        id: row.dataset.rowId,
        r: row.parentElement.getBoundingClientRect(),
      }))
      .sort((a, b) => a.r.top - b.r.top);
    const shown = items.filter(
      ({ r }) => r.bottom > box.top + 1 && r.top < box.bottom - 1,
    );
    let hole = shown.length
        ? Math.max(
            0,
            shown[0].r.top - box.top,
            box.bottom - shown.at(-1).r.bottom,
          )
        : box.height,
      overlap = 0;
    for (let i = 1; i < items.length; i++) {
      const a = items[i - 1].r,
        b = items[i].r;
      if (
        Math.max(a.bottom, b.top) < box.top ||
        Math.min(a.bottom, b.top) > box.bottom
      )
        continue;
      hole = Math.max(hole, b.top - a.bottom);
      overlap = Math.max(overlap, a.bottom - b.top);
    }
    const last = items.at(-1);
    return {
      hole: Math.round(hole),
      overlap: Math.round(overlap),
      last: last?.id,
      under: last ? Math.round(box.bottom - last.r.bottom) : null,
    };
  });
// To the newest message: the app's button, or, where it does not show (a list with all its newer rows), the call it ends
// in on the list, found through React.
const toNewest = async (page) => {
  const by = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((b) =>
      b.textContent.includes("Jump to present"),
    );
    if (button) {
      button.click();
      return "its button";
    }
    const l = document.querySelector("[data-message-scroller]");
    const key = Object.keys(l).find((k) => k.startsWith("__reactFiber$"));
    for (let f = l[key]; f; f = f.return) {
      const handle = (f.ref ?? f.memoizedProps?.ref)?.current;
      if (handle?.scrollToBottom) {
        handle.scrollToBottom("auto");
        return 'scrollToBottom("auto")';
      }
    }
    return null;
  });
  if (by === null) console.log("  ERROR no way to the newest message");
  const quiet = await settled(page);
  const fromEnd = await page.evaluate(() => {
    const l = document.querySelector("[data-message-scroller]");
    return Math.round(l.scrollHeight - l.scrollTop - l.clientHeight);
  });
  return { by, fromEnd, quiet, ...(await seams(page)) };
};
// virtua keeps a size it has measured: the reader goes to the first row once, with real wheel turns, and back to the
// end. The row's height as drawn there, or null where it never was. Firefox moves a page per turn at most, whatever
// the delta, so it takes many turns.
const travelled = async (page, id) => {
  const box = await page.locator("[data-message-scroller]").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const turn = async (delta) => {
    for (let i = 0; i < 60; i++) {
      await page.mouse.wheel(0, delta);
      await page.waitForTimeout(250);
      const left = await page.evaluate((up) => {
        const l = document.querySelector("[data-message-scroller]");
        return up ? l.scrollTop : l.scrollHeight - l.scrollTop - l.clientHeight;
      }, delta < 0);
      if (left <= 1) break;
    }
    await settled(page);
  };
  let height = null;
  for (let i = 0; i < 3 && height === null; i++) {
    await turn(-100000);
    height = await page.evaluate((id) => {
      const l = document.querySelector("[data-message-scroller]");
      const row = l.querySelector(`[data-row-id="${id}"]`);
      return l.scrollTop < 1 && row
        ? Math.round(row.getBoundingClientRect().height)
        : null;
    }, id);
  }
  await turn(100000);
  return height;
};
const stalled = async (browser, w, h, what) => {
  const reader = what === "wheel";
  const gone = what === "gone" || reader;
  // h-110 is seven lines tall, between the target and the view.
  const cut = what === "above" ? "h-110" : null;
  const stall = Number(process.env.STALL || 0);
  const mid = process.env.MID ? Math.max(2, Number(process.env.MID)) : 0;
  // above: the first loaded row is tall, for the height virtua sets aside at the delete is that row's.
  const { context, page, net } = await open(browser, PORT, w, h, {
    tall: cut ? "h-100" : null,
  });
  await store(page, reply(150, 104, "Jump here please"));
  await wait(900);
  // The list's own request for older rows is never answered: they come from here, at one moment.
  net.hold = true;
  await record(page);
  if (process.env.HOLDLOG) await watchHold(page);
  const first = cut ? await travelled(page, "h-100") : null;
  const start = mid ? await seams(page) : null;
  const action =
    gone || cut
      ? { type: "DELETE_MESSAGE", id: cut ?? hid(104) }
      : {
          type: "PREPEND_MESSAGES",
          channelId: "ch-general",
          messages: Array.from({ length: 40 }, (_, k) => message(60 + k, 1e6)),
          hasMoreBefore: true,
        };
  const quote = await page
    .locator("#message-h-150")
    .getByText("Jump here please")
    .elementHandle();
  if (reader) {
    const box = await page.locator("[data-message-scroller]").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }
  await page.evaluate(
    async ([quote, stall, mid, cut, action, reader]) => {
      const { useChatStore } = await import("/src/stores/chat-store.ts");
      const t = (window.__t = { asks: [], rests: [], smooth: [] });
      const mark = window.__mark;
      const land = () => {
        t.landed = performance.now();
        window.__mark(`LAND ${action.type}`);
        useChatStore.getState().dispatch(action);
      };
      const l = document.querySelector("[data-message-scroller]");
      const fromEnd = () => l.scrollHeight - l.scrollTop - l.clientHeight;
      // Mid-glide: the last write is the smooth one, the list moved in the last frame, and it is not there yet.
      const inGlide = (frames, before) => {
        const st = l.scrollTop;
        if (frames > 1)
          return requestAnimationFrame(() => inGlide(frames - 1, st));
        const to = Math.min(
          Math.max(t.dest, 0),
          l.scrollHeight - l.clientHeight,
        );
        const row = document.getElementById("message-h-104");
        t.at = {
          write: t.write.split(" <- ")[0],
          moved: Math.round((st - before) * 10) / 10,
          left: Math.round(to - st),
          fromEnd: Math.round(fromEnd()),
          target: row
            ? Math.round(
                row.getBoundingClientRect().top -
                  l.getBoundingClientRect().top +
                  row.offsetHeight / 2 -
                  l.clientHeight / 2,
              )
            : null,
        };
        t.mid =
          /^scrollTo \S+ smooth/.test(t.write) &&
          Math.abs(st - before) >= 0.5 &&
          Math.abs(to - st) > 1;
        if (cut) {
          const item = l.querySelector(`[data-row-id="${cut}"]`);
          const top = l.getBoundingClientRect().top;
          const first = [...l.querySelectorAll("[data-row-id]")]
            .filter((el) => el.getBoundingClientRect().bottom > top + 1)
            .map((el) => el.dataset.rowId)
            .sort()[0];
          t.cut = {
            height: item
              ? Math.round(item.getBoundingClientRect().height)
              : null,
            above: item
              ? item.getBoundingClientRect().bottom <= top + 1
              : cut < first,
          };
        }
        if (!reader) return land();
        arm();
      };
      // wheel: once the glide is far enough from the end for a return to it to show.
      const arm = () => {
        if (!t.mid || performance.now() - t.click > 4000) {
          t.gaveUp = true;
          return;
        }
        if (fromEnd() < 600) return requestAnimationFrame(arm);
        // After the list's own listener, which is on the list itself: the reader has ended the jump by now.
        window.addEventListener(
          "wheel",
          () => {
            const left =
              Math.min(Math.max(t.dest, 0), l.scrollHeight - l.clientHeight) -
              l.scrollTop;
            t.wheel = {
              fromEnd: Math.round(fromEnd()),
              left: Math.round(left),
            };
            t.mid = Math.abs(left) > 1;
            window.__mark("notch mid-glide");
            land();
            t.wheel.gone = Math.round(fromEnd());
            t.pulls = [];
            const top = l.getBoundingClientRect().top;
            const see = () => {
              t.seen = fromEnd();
              // A smooth write moves the row in the frames after it: how far up it came in 600 ms.
              for (const p of t.pulls)
                if (p.smooth && performance.now() - p.t < 600)
                  p.y1 = Math.min(p.y1, t.y(p.id) ?? -Infinity);
              const middle = top + l.clientHeight / 2;
              const row = [...l.querySelectorAll("[data-row-id]")].find(
                (el) => el.getBoundingClientRect().bottom > middle,
              );
              t.row = row && {
                id: row.dataset.rowId,
                y: t.y(row.dataset.rowId),
              };
              requestAnimationFrame(see);
            };
            t.y = (id) => {
              const row = l.querySelector(`[data-row-id="${id}"]`);
              return row ? row.getBoundingClientRect().top - top : null;
            };
            see();
          },
          { once: true, passive: true },
        );
        t.ready = true;
      };
      window.__mark = (x) => {
        const now = performance.now();
        if (x === "REST" && t.deleted !== undefined) t.rests.push(now);
        if (t.click !== undefined) {
          if (/^(scrollTo|scrollBy|set) /.test(x)) {
            t.write = x;
            // The mark comes after the write; a smooth one has not moved the list yet.
            if (t.pulls) {
              const [how, px, kind] = x.split(" <- ")[0].split(" ");
              const max = l.scrollHeight - l.clientHeight;
              const to =
                kind !== "smooth"
                  ? l.scrollTop
                  : Number(px) + (how === "scrollBy" ? l.scrollTop : 0);
              const left = max - Math.min(Math.max(to, 0), max);
              if (left < t.seen - 1 && t.row)
                t.pulls.push({
                  text: `${how} ${px}${kind ? ` ${kind}` : ""}, ${Math.round(t.seen)} -> ${Math.round(left)} from end`,
                  t: now,
                  smooth: kind === "smooth",
                  id: t.row.id,
                  y0: t.row.y,
                  y1: t.y(t.row.id) ?? -Infinity,
                });
              if (kind !== "smooth") t.seen = left;
            }
          }
          if (/^scrollTo \S+ smooth/.test(x)) {
            t.smooth.push(now);
            const first = t.dest === undefined && t.asks.length > 0;
            if (t.asks.length) t.dest = Number(x.split(" ")[1]);
            if (mid && first) requestAnimationFrame(() => inGlide(mid));
          }
          if (x === "HOLD 200 ms over") t.fallback = now;
          // Without MID the change of the rows comes in the task after the first ask.
          if (x.startsWith("ASK ") && t.asks.push(now) === 1 && !mid)
            setTimeout(land, 0);
        }
        mark(x);
      };
      const block = () => {
        t.stall = [performance.now()];
        window.__mark("stall begins");
        while (performance.now() - t.stall[0] < stall);
        t.stall.push(performance.now());
        window.__mark("stall ends");
      };
      t.deleted = performance.now();
      // above skips it: a removal above the view would drop the measured size of the tall first row.
      if (!cut) {
        window.__mark("delete h-125");
        useChatStore
          .getState()
          .dispatch({ type: "DELETE_MESSAGE", id: "h-125" });
      }
      await new Promise((r) => setTimeout(r, 0));
      if (!quote.isConnected) window.__mark("THE QUOTE IS NOT IN THE DOM");
      if (stall) setTimeout(block, 30);
      if (mid) t.began = Math.round(fromEnd());
      t.click = performance.now();
      window.__mark("click");
      quote.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    },
    [quote, stall, mid, cut, action, reader],
  );
  if (reader) {
    await page
      .waitForFunction(() => window.__t.ready || window.__t.gaveUp, null, {
        timeout: 6000,
      })
      .catch(() => {});
    if (await page.evaluate(() => window.__t.ready === true))
      await page.mouse.wheel(0, -100);
  }
  const quiet = await settled(page);
  const t = await page.evaluate(() => {
    const l = document.querySelector("[data-message-scroller]");
    const box = l.getBoundingClientRect();
    const view = [...l.querySelectorAll('[id^="message-"]')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.bottom > box.top + 1 && r.top < box.bottom - 1;
      })
      .map((el) => el.id.slice(8))
      .sort();
    const target = document.getElementById("message-h-104");
    return {
      ...window.__t,
      y: undefined,
      pulls: window.__t.pulls?.map((p) => ({
        ...p,
        y1: Number.isFinite(p.y1) ? p.y1 : null,
      })),
      st: Math.round(l.scrollTop),
      sh: l.scrollHeight,
      fromEnd: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight),
      view: view.length
        ? `${view[0]}..${view.at(-1)} (${view.length})`
        : "NO MESSAGE ROW",
      off: target
        ? Math.round(
            target.getBoundingClientRect().top -
              box.top +
              target.offsetHeight / 2 -
              l.clientHeight / 2,
          )
        : "gone",
    };
  });
  // After the result above is taken: none of this changes it. Seams before and after the notch, then to the newest.
  let more = null;
  if (mid) {
    const before = await seams(page);
    const notch = await notched(page);
    const after = await seams(page);
    const newest = await toNewest(page);
    const gap = [before, after].some(
      (s) => s.hole > start.hole + 1 || s.overlap > start.overlap + 1,
    );
    more = [
      notch,
      `seams at start/before/after the notch: hole ${start.hole}/${before.hole}/${after.hole}, overlap ${start.overlap}/${before.overlap}/${after.overlap}${gap ? ", seam GAP" : ""}`,
      `to newest by ${newest.by}: ${newest.fromEnd} from end, last row ${newest.last} ends ${newest.under} px above the bottom (${start.under} at start)${newest.fromEnd > 1 ? ", SHORT OF END" : ""}${newest.quiet ? "" : ", NOT QUIET at the newest"}`,
    ].join(", ");
  }
  const log = process.env.ALLLOG ? await page.evaluate(() => window.__f) : null;
  await context.close();
  const at = (x) => (x === undefined ? "never" : Math.round(x - t.click));
  const ask = t.asks[0];
  const early =
    ask !== undefined &&
    (!stall || t.stall?.[0] < ask) &&
    !t.rests.some((x) => x < ask);
  // y1 is null where the row was gone from the page (no Infinity in what the page hands over).
  const pulled = (t.pulls ?? []).map((p) => ({
    up: p.y1 === null || p.y1 < p.y0 - 1,
    text: `${p.text}, row ${p.id} ${Math.round(p.y0)} -> ${p.y1 === null ? "gone" : Math.round(p.y1)}`,
  }));
  const bad =
    ask === undefined ||
    (reader
      ? pulled.some((p) => p.up) || t.fromEnd < (t.wheel?.fromEnd ?? 0) - 200
      : gone
        ? t.fromEnd > 1
        : t.off === "gone" || Math.abs(t.off) > 40);
  const text = [
    `stall ${t.stall ? t.stall.map(at).join("..") : "none"}`,
    `click 0, asks ${t.asks.length} at ${t.asks.map(at).join(",") || "never"}`,
    `${early ? "EARLY" : "not early"} (scroll ends ${t.rests.map(at).join(",") || "none"}, 200 ms fallback ${process.env.HOLDLOG ? at(t.fallback) : "-"})`,
    `smooth written ${t.smooth.map(at).join(",") || "never"}`,
    `${gone ? "target went" : cut ? "row above went" : "rows landed"} ${at(t.landed)}`,
    `final ${t.st} of ${t.sh}`,
    gone ? `from end ${t.fromEnd}` : `target off ${t.off}`,
    ...(reader
      ? [
          t.wheel
            ? `READER ${t.wheel.fromEnd} -> ${t.wheel.gone} -> ${t.fromEnd} from end at the notch, as the target went, at rest (notch with ${t.wheel.left} px of the glide left), writes toward the end: ${pulled.map((p) => p.text).join("; ") || "none"}`
            : "no notch",
        ]
      : []),
    `in view ${t.view}`,
    ...(mid
      ? [
          `${t.mid ? "MID-GLIDE" : "not mid-glide"} (${t.at ? `last write ${t.at.write}, moved ${t.at.moved} in a frame, ${t.at.left} px left` : "no change made"})`,
          `began ${t.began} from end`,
          ...(gone && t.at
            ? [
                `when it went: ${t.at.fromEnd} from end, ${t.at.target ?? `${t.at.left} (by the write, row not drawn)`} from the target`,
              ]
            : []),
          ...(cut && t.cut
            ? [
                `${cut} ${t.cut.height === null ? "not drawn" : `${t.cut.height} px`}, ${t.cut.above ? "above the view" : "NOT above the view"}`,
              ]
            : []),
          ...(cut
            ? [
                first === null
                  ? "h-100 never drawn at the top: its size is the estimate"
                  : `h-100 ${first} px, measured (drawn at the top before the click)`,
              ]
            : []),
          more,
        ]
      : []),
    ...(quiet ? [] : ["NOT QUIET"]),
  ].join(", ");
  // gone is about a reader who began at the end; all newer rows are loaded here by construction.
  const empty =
    ask !== undefined &&
    (mid
      ? !t.mid ||
        (reader && !(t.wheel?.fromEnd >= 600)) ||
        ((gone || cut !== null) && t.began > 1) ||
        (cut !== null && (first === null || !t.cut?.above))
      : stall > 0 && !early);
  return { bad, text, log, empty };
};
// A run that shows nothing (a stall whose ask was not early, a change that was not mid-glide) is VOID: run again,
// 3 times at most.
const repeated = (what) => async (browser, w, h) => {
  for (let voids = 0; ; voids++) {
    const r = await stalled(browser, w, h, what);
    if (!r.empty)
      return { ...r, text: voids ? `${r.text} [after ${voids} void]` : r.text };
    if (voids === 3)
      return { bad: false, text: `VOID ${r.text} [after 3 void]`, log: r.log };
    console.log(`  void ${what} ${engineName} ${process.env.BUILD}: ${r.text}`);
  }
};
cases.older = repeated("older");
cases.gone = repeated("gone");
cases.above = repeated("above");
cases.wheel = repeated("wheel");
// Clips for the pull request. Everything the page says must come from the app's own source, the fixture page or the
// messages made here, and every link must stay on the page's host. What does not is told by its place, never its words.
let known = null;
let emoji = null;
const says = async (page, step) => {
  if (!known) {
    const files = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const at = `${dir}/${e.name}`;
        if (e.isDirectory()) return files(at);
        return /\.(tsx?|json)$/.test(e.name) ? [at] : [];
      });
    const dates =
      "January February March April May June July August September October November December Jan Feb Mar Apr Jun Jul Aug Sep Oct Nov Dec Monday Tuesday Wednesday Thursday Friday Saturday Sunday AM PM";
    known = new Set(
      [
        dates,
        ...[
          ...files(`${process.env.SOURCES}/src/components`),
          ...files(`${process.env.SOURCES}/src/lib`),
          new URL("./del.mjs", import.meta.url),
        ].map((f) => fs.readFileSync(f, "utf8")),
      ]
        .join("\n")
        .match(/[\p{L}\p{N}]+/gu),
    );
    // Where the app takes emoji pictures from. The request is stopped like any
    // other that leaves the page, so the clip shows none.
    emoji = fs
      .readFileSync(`${process.env.SOURCES}/src/lib/emoji.ts`, "utf8")
      .match(/STYLE_BASE_URL = `([^`$]+)\$/)[1];
  }
  const found = await page.evaluate(() => {
    const out = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const tag = n.parentElement?.tagName;
      if (!/^(SCRIPT|STYLE|NOSCRIPT)$/.test(tag ?? ""))
        out.push([`text in ${tag}`, n.data]);
    }
    for (const el of document.querySelectorAll("*")) {
      for (const name of ["alt", "placeholder", "title", "aria-label"])
        if (el.getAttribute(name))
          out.push([`${name} of ${el.tagName}`, el.getAttribute(name)]);
      if (typeof el.value === "string" && el.value)
        out.push([`value of ${el.tagName}`, el.value]);
      for (const name of ["href", "src", "poster"])
        if (el.getAttribute(name))
          out.push([
            `LINK ${name} of ${el.tagName}`,
            new URL(el.getAttribute(name), location.href).href,
          ]);
    }
    return [out, location.origin];
  });
  const own = new RegExp(`\\b(${ownNames().join("|")})\\b`, "i");
  const strange = found[0].filter(([where, words]) => {
    if (own.test(words)) return true;
    if (where.startsWith("LINK "))
      return !(
        words.startsWith(`${found[1]}/`) ||
        /^(data:image\/|blob:)/.test(words) ||
        (words.startsWith(emoji) &&
          /^[\d.]+\/img\/twitter\/64\/[\da-f-]+\.png$/.test(
            words.slice(emoji.length),
          ))
      );
    // Labels are put together from several texts, so each word is looked up, as a whole word.
    return (words.match(/[\p{L}\p{N}]+/gu) ?? []).some(
      (word) => !/^\d+$/.test(word) && !known.has(word),
    );
  });
  console.log(
    `  says ${step}: ${found[0].length} words and links, not known ${strange.length}`,
  );
  for (const [where, words] of strange.slice(0, 40))
    console.log(`  says ${step}: not known, ${where}, ${words.length} long`);
  if (strange.length) throw new Error("words that are not known");
};
const caption = (page, text, line) =>
  page.evaluate(
    ([text, line]) => {
      let bar = document.getElementById("clip-bar");
      if (!bar) {
        bar = document.createElement("div");
        bar.id = "clip-bar";
        bar.style.cssText =
          "position:fixed;left:0;right:0;top:0;z-index:99999;pointer-events:none;padding:8px 12px;background:#111;color:#fff;font:600 16px sans-serif";
        document.body.append(bar);
      }
      bar.textContent = text;
      if (line === undefined) return;
      const mark = document.createElement("div");
      mark.style.cssText = `position:fixed;left:0;right:0;top:${line}px;z-index:99998;pointer-events:none;border-top:3px dashed #e11d48`;
      document.body.append(mark);
    },
    [text, line],
  );
const BUILT = { released: "Released", change: "This change" };
const clipped = async (page, context, name, from, off) => {
  const video = page.video();
  await context.close();
  const file = `${process.env.CLIP}/${name}-${process.env.BUILD}`;
  await video.saveAs(`${file}.webm`);
  await video.delete();
  fs.writeFileSync(`${file}.from`, String(from / 1000));
  return { bad: Math.abs(off) > 40, text: `clip ${name}: ${off} px off` };
};
// The reader has scrolled up; five messages above what they see are deleted.
cases.CLIPC = async (browser, w, h) => {
  const { context, page } = await open(browser, PORT, w, h);
  const side = BUILT[process.env.BUILD];
  await says(page, "start");
  await scrollUp(page, 1400);
  const a = await anchor(page);
  const top = () =>
    page.evaluate(
      (id) => document.getElementById(id)?.getBoundingClientRect().top ?? 1e6,
      a.id,
    );
  const before = await top();
  await caption(page, `${side}: scrolled up`, before);
  await says(page, "scrolled up");
  await wait(1500);
  const from = Date.now() - page.__since - 1500;
  const n = Number(a.id.slice(-3));
  await removeEach(
    page,
    [2, 3, 4, 5, 6].map((k) => hid(n - k)),
    40,
  );
  await caption(page, `${side}: five messages above deleted`);
  await wait(2500);
  await says(page, "after the delete");
  return clipped(
    page,
    context,
    "one",
    from,
    Math.round((await top()) - before),
  );
};
// A click on a reply, and a message on the way deleted 120 ms later.
cases.CLIPB = async (browser, w, h) => {
  const { context, page } = await open(browser, PORT, w, h);
  const side = BUILT[process.env.BUILD];
  await store(page, reply(150, 104, "Jump here please"));
  await wait(900);
  await wheel(page, -100, 900);
  await caption(page, `${side}: at a reply (slowed clip)`);
  await says(page, "start");
  await wait(1000);
  const from = Date.now() - page.__since - 700;
  const quote = await page
    .locator("#message-h-150")
    .getByText("Jump here please")
    .elementHandle();
  await page.evaluate(
    async ([quote, id]) => {
      const { useChatStore } = await import("/src/stores/chat-store.ts");
      window.__slow = true;
      quote.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
      await new Promise((r) => setTimeout(r, 120));
      useChatStore.getState().dispatch({ type: "DELETE_MESSAGE", id });
    },
    [quote, hid(125)],
  );
  await caption(page, `${side}: reply clicked, another message deleted`);
  await wait(3000);
  await says(page, "after the jump");
  const { off } = await centred(page, hid(104));
  return clipped(page, context, "two", from, off === "gone" ? 1e6 : off);
};
// The rows for a load that failed, at each edge of the list. One run takes every page in turn: it measures what
// overlaps what and whether a row in view moves when the failed row comes and goes, takes the pictures (Chromium, in
// $SHOTS) and, on the change, retries by keyboard and says where the focus went. Released has no such row: its pages
// show what the reader saw.
const ROW_TEXT = "Couldn't load messages.";
const LOAD = {
  top: "before",
  banner: "before",
  bottom: "after",
  opening: "newest",
  // Older messages that simply arrive, to compare with a retry's.
  control: "before",
  // The first message under the row, with the list at its very start.
  first: "before",
  // As `bottom`: a retry that brings nothing, and a press on "Jump to present".
  empty: "after",
  present: "after",
};
const until = async (test, why) => {
  for (let i = 0; i < 100; i++) {
    if (test()) return;
    await wait(100);
  }
  throw new Error(why);
};
const places = (page) =>
  page.evaluate(() => {
    const l = document.querySelector("[data-message-scroller]");
    if (!l) return {};
    const box = l.getBoundingClientRect();
    return Object.fromEntries(
      [...l.querySelectorAll('[id^="message-"]')].flatMap((el) => {
        const r = el.getBoundingClientRect();
        return r.bottom > box.top && r.top < box.bottom ? [[el.id, r.top]] : [];
      }),
    );
  });
// null where no row was in view both times.
const movedBy = (a, b) => {
  const both = Object.keys(a).filter((id) => id in b);
  return both.length
    ? Math.round(Math.max(...both.map((id) => Math.abs(b[id] - a[id]))))
    : null;
};
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return "the page body";
    if (el.matches("[data-message-scroller]")) return "the list";
    return el.tagName === "BUTTON"
      ? `a button, "${el.textContent.trim()}"`
      : el.tagName;
  });
const layout = (page) =>
  page.evaluate((ROW_TEXT) => {
    const button = (words) =>
      [...document.querySelectorAll("button")].find((b) =>
        b.textContent.trim().startsWith(words),
      ) ?? null;
    const said =
      [...document.querySelectorAll('[role="status"] span')].find(
        (s) => s.textContent === ROW_TEXT,
      ) ?? null;
    const day = document.querySelector(
      "[data-message-scroller] ~ [data-visible]",
    );
    const list = document.querySelector("[data-message-scroller]");
    // The composer: the largest box around the text field that holds no list.
    let composer = document.querySelector("textarea");
    while (
      composer?.parentElement &&
      !composer.parentElement.querySelector("[data-message-scroller]") &&
      composer.parentElement !== document.body
    )
      composer = composer.parentElement;
    const boxes = {
      list,
      row: said?.parentElement ?? null,
      banner: button("Mark as read")?.closest('[role="status"]') ?? null,
      day,
      jump: button("Jump to present"),
      composer: list ? composer : (document.querySelector("textarea") ?? null),
    };
    const px = (r) =>
      `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`;
    const lines = Object.entries(boxes).map(
      ([name, el]) =>
        `${name} ${el ? px(el.getBoundingClientRect()) : "absent"}${el && name === "day" ? ` (${el.dataset.visible === "true" ? "shown" : "not shown"})` : ""}`,
    );
    const names = Object.keys(boxes).filter((k) => k !== "list" && boxes[k]);
    const over = names.flatMap((a, i) =>
      names.slice(i + 1).flatMap((b) => {
        const p = boxes[a].getBoundingClientRect();
        const q = boxes[b].getBoundingClientRect();
        const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
        const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
        return w > 0.5 && h > 0.5
          ? [`${a} and ${b} by ${Math.round(w)}x${Math.round(h)}`]
          : [];
      }),
    );
    lines.push(`overlaps: ${over.join(", ") || "none"}`);
    const text = (name, el) =>
      el &&
      lines.push(
        `${name} text: ${el.clientWidth} of ${el.scrollWidth} px shown${el.scrollWidth > el.clientWidth ? " (CUT)" : ""}`,
      );
    text("row", said);
    text("banner", boxes.banner?.querySelector("span.truncate"));
    let covered = false;
    for (const words of ["Try again", "Jump to present"]) {
      const b = button(words);
      if (!b) continue;
      const r = b.getBoundingClientRect();
      const at = document.elementFromPoint(
        r.x + r.width / 2,
        r.y + r.height / 2,
      );
      const whole =
        r.left >= 0 &&
        r.right <= innerWidth &&
        r.top >= 0 &&
        r.bottom <= innerHeight &&
        b.scrollWidth <= b.clientWidth;
      const onTop = b === at || b.contains(at);
      if (!whole || !onTop) covered = true;
      lines.push(
        `"${words}" ${px(r)}: ${whole ? "whole" : "CUT"}, ${onTop ? "topmost at its centre" : `COVERED at its centre by ${at?.tagName}`}`,
      );
    }
    return {
      lines,
      row: !!said,
      banner: !!boxes.banner,
      jump: !!boxes.jump,
      covered,
    };
  }, ROW_TEXT);

// The rows in view: each message's top from the list's and its height, and the height of its whole row.
const detail = (page) =>
  page.evaluate(() => {
    const l = document.querySelector("[data-message-scroller]");
    if (!l) return { at: 0, tall: 0, max: 0, head: 0, rows: [] };
    const box = l.getBoundingClientRect();
    const head = l.firstElementChild;
    return {
      at: Math.round(l.scrollTop),
      tall: l.clientHeight,
      max: Math.round(l.scrollHeight - l.clientHeight),
      head:
        head && !head.querySelector("[data-row-id]")
          ? Math.round(head.getBoundingClientRect().height)
          : 0,
      rows: [...l.querySelectorAll("[data-row-id]")].flatMap((row) => {
        const el =
          row.querySelector(`[id="message-${row.dataset.rowId}"]`) ?? row;
        const r = el.getBoundingClientRect();
        return r.bottom > box.top && r.top < box.bottom
          ? [
              {
                id: row.dataset.rowId,
                y: r.top - box.top,
                h: r.height,
                row: row.getBoundingClientRect().height,
              },
            ]
          : [];
      }),
    };
  });
const shifts = (say, label, a, b) => {
  say(
    `${label}: list header ${a.head} > ${b.head} px, scrollTop ${a.at} > ${b.at}, end ${a.max} > ${b.max}`,
  );
  const n = Math.round;
  for (const r of a.rows) {
    const q = b.rows.find((x) => x.id === r.id);
    say(
      q
        ? `${label}: ${r.id} y ${n(r.y)} > ${n(q.y)} (moved ${n(q.y - r.y)}), message ${n(r.h)} > ${n(q.h)}, its row ${n(r.row)} > ${n(q.row)}`
        : `${label}: ${r.id} not in view after`,
    );
  }
  // The row under the reader, the one at the middle of the list, and the first loaded one.
  const moved = (r) => {
    const q = r && b.rows.find((x) => x.id === r.id);
    return q ? `${r.id} moved ${n(q.y - r.y)} px` : `${r?.id ?? "none"}: gone`;
  };
  const under = a.rows.filter((r) => r.y <= a.tall / 2).at(-1);
  say(
    `${label}: under the reader ${moved(under)}; first row in view ${moved(a.rows[0])}`,
  );
};
const toLowest = (page) =>
  list(page, (l) => {
    l.scrollTop = l.scrollHeight;
  });
// The list's bottom edge: the failed row, "Jump to present" and the last loaded message.
const edge = (page) =>
  page.evaluate((ROW_TEXT) => {
    const l = document.querySelector("[data-message-scroller]");
    const box = l.getBoundingClientRect();
    const said = [...document.querySelectorAll('[role="status"] span')].find(
      (s) => s.textContent === ROW_TEXT,
    );
    const row = said?.parentElement.getBoundingClientRect();
    const jump = [...document.querySelectorAll("button")]
      .find((b) => b.textContent.trim().startsWith("Jump to present"))
      ?.getBoundingClientRect();
    const messages = [...l.querySelectorAll('[id^="message-"]')];
    const last = messages.reduce((a, b) =>
      b.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom
        ? b
        : a,
    );
    const r = last.getBoundingClientRect();
    const n = Math.round;
    const under = !row
      ? []
      : messages.flatMap((el) => {
          const q = el.getBoundingClientRect();
          const by = Math.min(q.bottom, row.bottom) - Math.max(q.top, row.top);
          return by > 0.5 ? [`${el.id.slice(8)} by ${n(by)} px`] : [];
        });
    const lines = [
      `list ${n(box.top)}..${n(box.bottom)}, last loaded ${last.id.slice(8)} ${n(r.top)}..${n(r.bottom)}`,
    ];
    if (row)
      lines.push(
        `failed row ${n(row.top)}..${n(row.bottom)}, ${n(box.bottom - row.bottom)} px above the list's bottom edge; last message ends ${n(row.top - r.bottom)} px above the row`,
        `rows partly under the failed row: ${under.join(", ") || "none"}`,
      );
    if (jump) {
      // Text of the last message that the button lies over.
      let hidden = 0;
      const walk = document.createTreeWalker(last, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        if (!t.data.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(t);
        for (const q of range.getClientRects())
          if (
            Math.min(q.right, jump.right) - Math.max(q.left, jump.left) > 0.5 &&
            Math.min(q.bottom, jump.bottom) - Math.max(q.top, jump.top) > 0.5
          )
            hidden++;
      }
      lines.push(
        `"Jump to present" ${n(jump.top)}..${n(jump.bottom)}, ${row ? `${n(row.top - jump.bottom)} px above the row` : `${n(box.bottom - jump.bottom)} px above the list's bottom edge`}; lies over ${hidden} lines of the last message's text`,
      );
    }
    return {
      lines,
      hidden: lines.some((l) => / lies over [1-9]/.test(l)),
      right:
        !!row &&
        !!jump &&
        Math.abs(box.bottom - row.bottom) < 1 &&
        Math.abs(row.top - jump.bottom - 8) < 1,
      under: under.length,
    };
  }, ROW_TEXT);
// What of the first loaded message's header is free: its name, time and avatar against the failed row and the day label.
const firstHeader = (page) =>
  page.evaluate(
    ([ROW_TEXT, names]) => {
      const l = document.querySelector("[data-message-scroller]");
      const said = [...document.querySelectorAll('[role="status"] span')].find(
        (s) => s.textContent === ROW_TEXT,
      );
      const row = said?.parentElement;
      const day = document.querySelector(
        "[data-message-scroller] ~ [data-visible='true']",
      );
      const first = [...l.querySelectorAll('[id^="message-"]')].reduce(
        (a, b) =>
          b.getBoundingClientRect().top < a.getBoundingClientRect().top ? b : a,
      );
      const leaf = (test) =>
        [...first.querySelectorAll("*")].find(
          (e) => !e.childElementCount && test(e.textContent.trim()),
        );
      const parts = {
        name: leaf((t) => names.includes(t)),
        time:
          first.querySelector("time") ?? leaf((t) => /\d{1,2}:\d\d/.test(t)),
        avatar: first.querySelector("img, [class*='rounded-full']"),
      };
      const n = Math.round;
      const over = (r, el) => {
        if (!el) return 0;
        const q = el.getBoundingClientRect();
        const wide = Math.min(r.right, q.right) - Math.max(r.left, q.left);
        const high = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
        return wide > 0.5 && high > 0.5 ? n(high) : 0;
      };
      const span = (el) => {
        const r = el.getBoundingClientRect();
        return `${n(r.top)}..${n(r.bottom)}`;
      };
      return [
        `list from ${n(l.getBoundingClientRect().top)}, failed row ${row ? span(row) : "none"}, day label ${day ? span(day) : "not shown"}, first message ${first.id.slice(8)} ${span(first)}`,
        ...Object.entries(parts).map(([part, el]) => {
          if (!el) return `its ${part}: not found`;
          const r = el.getBoundingClientRect();
          const x = r.left + r.width / 2;
          const points = [r.top + 2, r.top + r.height / 2, r.bottom - 2];
          const free = points.filter((y) => {
            const at = document.elementFromPoint(x, y);
            return el === at || el.contains(at);
          }).length;
          return `its ${part} ${span(el)}: ${over(r, row)} of ${n(r.height)} px under the failed row, ${over(r, day)} under the day label; topmost at ${free} of 3 points`;
        }),
      ];
    },
    [ROW_TEXT, users.map((u) => u.display_name)],
  );
// A page that is not set up says at once what it shows instead.
const must = async (page, id) => {
  try {
    await page.locator(`#message-${id}`).waitFor({ timeout: 10_000 });
  } catch {
    const seen = await page.evaluate(() =>
      [...document.querySelectorAll("[data-row-id]")].map(
        (r) => r.dataset.rowId,
      ),
    );
    throw new Error(
      `NOT SET UP: no ${id}, the list shows ${seen.length} rows, ${seen[0]} to ${seen.at(-1)}`,
    );
  }
};

const rowPage = async (browser, what, theme, w, h) => {
  const released = process.env.BUILD === "released";
  const at = await open(browser, PORT, w, h, {
    theme,
    serveAfter: true,
    // Unread rows from h-125 on, in a window that is not looked at, so they stay unread.
    ...(what === "banner" && {
      readAt: "2026-10-21T12:04:30Z",
      away: true,
      ready: false,
    }),
    ...(what === "opening" && { gate: "newest", ready: false }),
  });
  const { context, page, net, errors } = at;
  const tag = `${engineName} ${what} ${theme} ${w}x${h}`;
  const say = (line) =>
    console.log(`  rows ${process.env.BUILD} ${tag}: ${line}`);
  let bad = false;
  const low = LOAD[what] === "after";
  try {
    if (what === "banner") await must(page, hid(125));
    if (low) {
      // The start of the quote, pressed as a reader would; what lies at that point is said before and with the pointer.
      const quote = page
        .locator("#message-h-149")
        .getByText("Message number 5.", { exact: true });
      const spot = await quote.boundingBox();
      const x = spot.x + 4;
      const y = spot.y + 4;
      const there = () =>
        page.evaluate(
          ([x, y]) => {
            const el = document.elementFromPoint(x, y);
            const in_ = el?.closest('[role="toolbar"]')
              ? "the hover bar"
              : el?.closest('button[aria-label^="Reply to"]')
                ? "the quote"
                : "neither the quote nor the hover bar";
            return `${el?.tagName} in ${in_}, of ${el?.closest('[id^="message-"]')?.id ?? "no message"}`;
          },
          [x, y],
        );
      const before = await there();
      await page.mouse.move(x, y);
      await wait(600);
      const under = await there();
      let pressed = "clicked";
      await quote
        .click({ position: { x: 4, y: 4 }, timeout: 5000 })
        .catch((e) => {
          pressed = `not clicked: ${e.message.split("\n").find((l) => l.includes("intercepts")) ?? "timed out"}`;
        });
      await wait(1500);
      const jumped = await page.locator(`#message-${hid(5)}`).count();
      if (what === "bottom" && theme === "light")
        say(
          `the quote's click point ${Math.round(x)},${Math.round(y)}: ${before}; with the pointer there: ${under}; ${pressed}, asked for the messages around it ${net.asks.around ?? 0} times, h-005 ${jumped ? "shown" : "NOT shown"}`,
        );
      if (!jumped) await quote.dispatchEvent("click");
      await must(page, hid(5));
      await wait(1500);
    }
    if (what !== "opening") {
      net.gate = LOAD[what];
      for (let i = 0; i < 60 && !net.answer; i++)
        await wheel(page, low ? 500 : -500, 150);
    }
    await until(() => net.answer, "the load was not asked for");
    if (low) await toLowest(page);
    await wait(800);
    if (what === "control") {
      const before = await detail(page);
      net.answer(true);
      await wait(1500);
      shifts(say, "older messages arrive", before, await detail(page));
      return { tag, bad };
    }
    const asked = await places(page);
    const asks = net.asks[LOAD[what]];
    const answer = net.answer;
    answer(false);
    await wait(1500);
    if (what === "first") {
      // Scrolling there is the reader moving, which may ask again: that fails too.
      net.answer = null;
      await list(page, (l) => {
        l.scrollTop = 0;
      });
      await wait(800);
      net.answer?.(false);
      await wait(1500);
      const d = await detail(page);
      say(`scrollTop ${d.at}, list header ${d.head} px`);
      for (const line of await firstHeader(page)) say(line);
      if (engineName === "chromium") {
        await says(page, tag);
        await page.screenshot({
          path: `${process.env.SHOTS}/first-${released ? "before" : "after"}-${theme}-${w}x${h}.png`,
        });
      }
      return { tag, bad };
    }
    const came = movedBy(asked, await places(page));
    const seen = await layout(page);
    for (const line of seen.lines) say(line);
    say(
      `failed row ${seen.row ? "shown" : "none"}; rows in view as it failed${low ? ", reader at the very end" : ""}: ${came === null ? "none to compare" : `moved ${came} px`}`,
    );
    if (!released)
      bad = !seen.row || seen.covered || (came !== null && came !== 0);
    if (released && what === "bottom" && !seen.jump)
      say(
        "main believes it is at the present: the load failed and Jump to present is gone",
      );
    // A page that is not the one asked for shows nothing.
    if (
      (what === "banner" && !seen.banner) ||
      (what === "bottom" && !released && !seen.jump)
    ) {
      say(
        `NOT SET UP: no ${what === "banner" ? "unread banner" : "Jump to present"}`,
      );
      bad = true;
    }
    if (low) {
      say(`asked again with no move of the reader's: ${net.asks.after - asks}`);
      if (!released && net.asks.after !== asks) bad = true;
      // The end of the list as it is now, which may be further down.
      net.answer = null;
      await toLowest(page);
      await wait(800);
      if (net.answer) {
        say("the reader's scroll to the end asked again; that fails too");
        net.answer(false);
        await wait(1500);
      }
      const at = await edge(page);
      for (const line of at.lines) say(`at the lowest position: ${line}`);
      if (!released && (!at.right || at.under || at.hidden)) bad = true;
    }
    if (what === "present") {
      // A real press: it fails if anything lies over the button.
      await page.getByRole("button", { name: "Jump to present" }).click();
      await must(page, hid(149));
      await wait(1500);
      const left = await fromBottom(page);
      const stays =
        (await page.getByRole("button", { name: "Jump to present" }).count()) +
        (await page.getByText(ROW_TEXT, { exact: true }).count());
      say(
        `a press on Jump to present: ${left} px from the newest message's end, button and row ${stays ? "still there" : "gone"}`,
      );
      if (left > 1 || stays) bad = true;
      return { tag, bad };
    }
    if (
      !["opening", "empty", "present"].includes(what) &&
      engineName === "chromium"
    ) {
      await says(page, tag);
      await page.screenshot({
        path: `${process.env.SHOTS}/rows-${released ? "before" : "after"}-${what}-${theme}-${w}x${h}.png`,
      });
    }
    if (!released && seen.row) {
      await page.getByRole("button", { name: "Try again" }).focus();
      net.answer = null;
      await page.keyboard.press("Enter");
      await until(() => net.answer, "the retry was not sent");
      await wait(500);
      say(`focus while it tries: ${await focused(page)}`);
      const tried = await places(page);
      const before = await detail(page);
      const sent = net.asks[LOAD[what]];
      net.empty = what === "empty";
      if (net.empty) say("the retry brings nothing new");
      net.answer(true);
      await page
        .getByText(ROW_TEXT, { exact: true })
        .waitFor({ state: "detached", timeout: 20_000 });
      await wait(1500);
      const went = movedBy(tried, await places(page));
      say(
        `focus after the retry got through: ${await focused(page)}; rows in view as the row went: ${went === null ? "none to compare" : `moved ${went} px`}`,
      );
      if (what !== "opening")
        shifts(say, "the retry gets through", before, await detail(page));
      if (low) say(`asked again after the retry: ${net.asks.after - sent}`);
      let judged = went;
      if (what === "top" || what === "banner") {
        const first = `message-${before.rows[0]?.id}`;
        delete tried[first];
        judged = movedBy(tried, await places(page));
        say(
          `rows below the first one in view as the row went: ${judged === null ? "none to compare" : `moved ${judged} px`}`,
        );
      }
      if (what !== "empty" && judged !== null && judged !== 0) bad = true;
    }
    if (errors.length) say(`page errors: ${errors.length}, first ${errors[0]}`);
  } finally {
    await context.close();
  }
  return { tag, bad };
};

cases.ROWS = async (browser) => {
  const wrong = [];
  for (const [w, h] of [
    [900, 700],
    [390, 844],
  ])
    for (const theme of ["light", "dark"])
      for (const what of Object.keys(LOAD)) {
        // The opening is only asked where the focus goes: one theme, the change.
        // The two that only measure need one theme.
        if (
          (["opening", "empty", "present"].includes(what) &&
            process.env.BUILD === "released") ||
          (theme === "dark" &&
            ["opening", "control", "first", "empty", "present"].includes(what))
        )
          continue;
        const tag = `${what} ${theme} ${w}x${h}`;
        try {
          if ((await rowPage(browser, what, theme, w, h)).bad) wrong.push(tag);
        } catch (e) {
          console.log(
            `  rows ${process.env.BUILD} ${engineName} ${tag}: ERROR ${String(e.message).split("\n")[0].slice(0, 300)}`,
          );
          wrong.push(`${tag} (error)`);
        }
      }
  return {
    bad: wrong.length > 0,
    text: wrong.length
      ? `wrong in ${wrong.join("; ")}`
      : "every page as expected",
  };
};
// The hover bar over a reply quote, released beside the change. Rows near the end reply to loaded messages: h-146
// another's, its quote and first line long; h-147 the reader's own, one short line; h-148 right under it; h-134 one to
// bring under the day label. Every check prints what it found. Bad is a quote the bar covers, a press on a quote that
// does not jump or that changes a reaction, a bar button that does not work, or a bar that goes away on the way to it.
const rowAt = (n) => `#message-${hid(n)}`;
const barAt = (n) => `${rowAt(n)} [role="toolbar"]`;
const quoteAt = (n) => `${rowAt(n)} button[aria-label^="Reply to"]`;
const linkAt = (n) => `${rowAt(n)} a[href]`;
const boxOf = (page, sel) => page.locator(sel).first().boundingBox();

// Read from the store: after a jump the pressed row need not be mounted.
const reactionsOf = (page, n) =>
  page.evaluate(async (id) => {
    const { useChatStore } = await import("/src/stores/chat-store.ts");
    const m = useChatStore.getState().messages.find((x) => x.id === id);
    if (!m) return "message gone";
    return (
      (m.reactions ?? []).map((r) => `${r.emoji}x${r.count}`).join(" ") ||
      "none"
    );
  }, hid(n));
const barShown = async (page, n) => {
  for (let i = 0; i < 20; i++) {
    const opacity = await page.evaluate((sel) => {
      const bar = document.querySelector(sel);
      return bar ? Number(getComputedStyle(bar).opacity) : 0;
    }, barAt(n));
    if (opacity > 0.99) return true;
    await wait(50);
  }
  return false;
};
const jumpedTo = async (page, n) => {
  for (let i = 0; i < 60; i++) {
    const on = await page.evaluate(
      (sel) => document.querySelector(sel)?.dataset.highlight === "on",
      rowAt(n),
    );
    if (on) return true;
    await wait(50);
  }
  return false;
};
// Points along an element, and how many of them a hover bar takes.
const taken = (page, sel) =>
  page.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    let all = 0;
    let by = 0;
    for (const y of [r.top + 2, r.top + r.height / 2, r.bottom - 2])
      for (let x = r.left + 2; x < r.right - 1; x += 6) {
        all++;
        if (document.elementFromPoint(x, y)?.closest('[role="toolbar"]')) by++;
      }
    return { all, by };
  }, sel);
const places2 = async (page, n) => {
  const r = await boxOf(page, rowAt(n));
  const at = async (sel) => {
    const b = await boxOf(page, sel);
    return `x ${Math.round(b.x - r.x)}..${Math.round(b.x - r.x + b.width)} y ${Math.round(b.y - r.y)}..${Math.round(b.y - r.y + b.height)}`;
  };
  return `row ${Math.round(r.width)}x${Math.round(r.height)}, quote ${await at(quoteAt(n))}, bar ${await at(barAt(n))}`;
};
// Back to the end, nothing hovered or focused.
const homeAgain = async (page, mouse = true) => {
  if (mouse) await page.mouse.move(2, 2);
  await page.evaluate(() => document.activeElement?.blur?.());
  // From a jump the newer pages come one by one: at the end once the last rows are there and two looks agree.
  let last = "";
  for (let i = 0; i < 40; i++) {
    const now = await list(
      page,
      (l, rows) => {
        const left = l.scrollHeight - l.scrollTop - l.clientHeight;
        l.scrollTop = l.scrollHeight;
        return rows.every((row) => document.querySelector(row)) && left < 2
          ? `${l.scrollHeight}`
          : "";
      },
      [146, 147, 148, 149].map(rowAt),
    );
    if (now && now === last) break;
    last = now;
    await wait(400);
  }
  // In a low window h-146 lies above the list's top: down to 60 px under it, clear of the day label.
  await list(
    page,
    (l, row) => {
      const over =
        l.getBoundingClientRect().top +
        60 -
        document.querySelector(row).getBoundingClientRect().top;
      if (over > 0) l.scrollTop -= over;
    },
    rowAt(146),
  );
  await wait(500);
};
// The pointer comes in from below the list and stops on the point.
const comeTo = async (page, point) => {
  const box = await boxOf(page, "[data-message-scroller]");
  await page.mouse.move(point.x, box.y + box.height + 30, { steps: 3 });
  await page.mouse.move(point.x, point.y, { steps: 12 });
};
const pointOn = async (page, sel, where) => {
  const b = await boxOf(page, sel);
  return {
    x: where === "centre" ? b.x + b.width / 2 : b.x + b.width - 8,
    y: b.y + b.height / 2,
  };
};
// In the gutter under the avatar, where neither the row's own bar nor the next row's lies.
const restOn = async (page, n, dx = 34) => {
  const r = await boxOf(page, rowAt(n));
  await comeTo(page, { x: r.x + dx, y: r.y + r.height - 8 });
  return barShown(page, n);
};

const hoverPage = async (browser, w, h, opts = {}) => {
  const at = await open(browser, PORT, w, h, opts);
  const sent = [];
  await at.page.route(/\/api\/channels\/[^/]+\/reactions/, async (route) => {
    const req = route.request();
    const body = req.postDataJSON() ?? {};
    sent.push(`${req.method()} ${body.emoji} on ${body.message_id}`);
    await route.fulfill({ json: {} });
  });
  // Deletes are only counted: the row goes with the server's event, which nobody sends here.
  const deletes = [];
  at.page.on("request", (req) => {
    if (req.method() === "DELETE" && /\/messages$/.test(req.url()))
      deletes.push(req.postDataJSON()?.message_id);
  });
  await at.page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => void (window.__copied = text),
      },
    });
  });
  return { ...at, sent, deletes };
};

// A press or a tap on a row's quote, and what came of it.
const pressQuote = async ({ page, sent }, row, to, point, touch) => {
  const watched = [147, row].filter((n, i, all) => all.indexOf(n) === i);
  const read = async () =>
    (
      await Promise.all(
        watched.map(async (n) => `h-${n} ${await reactionsOf(page, n)}`),
      )
    ).join(", ");
  const before = await read();
  sent.length = 0;
  let bar = "";
  if (touch) await page.touchscreen.tap(point.x, point.y);
  else {
    await page.mouse.move(point.x, point.y, { steps: 12 });
    bar = `bar ${(await barShown(page, row)) ? "shown" : "NOT SHOWN"}, `;
    await page.mouse.down();
    await page.mouse.up();
  }
  const went = await jumpedTo(page, to);
  await wait(300);
  const after = await read();
  return {
    good: went && before === after && !sent.length && !bar.includes("NOT"),
    text: `${bar}${went ? "jumped" : "NO JUMP"}; reactions before [${before}] after [${after}]; ${sent.length} reaction requests${sent.length ? `: ${sent.join(", ")}` : ""}`,
  };
};

const travel = async (page, n, from, to) => {
  const steps = Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 3);
  let lost = 0;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps,
    );
    const there = await page.evaluate(
      ([row, bar]) =>
        !!document.querySelector(bar) &&
        document.querySelector(row).matches(":hover"),
      [rowAt(n), barAt(n)],
    );
    if (!there) lost++;
  }
  await wait(150);
  return { steps, lost, shown: await barShown(page, n) };
};
const endButtons = (page, n) =>
  page.locator(barAt(n)).evaluate((bar) => {
    const seen = [...bar.querySelectorAll("button")].filter(
      (b) => b.getClientRects().length,
    );
    return [seen[0], seen.at(-1)].map((b) => b.getAttribute("aria-label"));
  });

// One check on a page of its own: on the released build a press that hits the bar may edit, delete or react, and the
// next check must not find that.
const onFresh = async (browser, w, h, opts, fn) => {
  const at = await hoverPage(browser, w, h, opts);
  try {
    await homeAgain(at.page, !opts.touch);
    await fn(at);
  } finally {
    await at.context.close();
  }
};

const hoverMouse = async (browser, w, h, note, say) => {
  const errors = [];
  const fresh = (variant, fn) =>
    onFresh(browser, w, h, { touch: false }, async (at) => {
      if (variant === "shift") await at.page.keyboard.down("Shift");
      await fn(at);
      errors.push(...at.errors);
    });
  {
    for (const variant of ["default", "shift"]) {
      for (const [row, to] of [
        [146, 104],
        [147, 110],
      ]) {
        const tag = `${variant} bar, h-${row}${row === 147 ? " (own)" : ""}`;
        await fresh(variant, async ({ page }) => {
          note(await restOn(page, row), `${tag}: no bar`);
          say(`${tag}: ${await places2(page, row)}`);
          const t = await taken(page, quoteAt(row));
          say(`${tag}: the bar takes ${t.by} of ${t.all} points on the quote`);
          note(t.by === 0, `${tag}: quote covered`);
        });
        for (const where of ["centre", "right end"])
          await fresh(variant, async (at) => {
            const point = await pointOn(at.page, quoteAt(row), where);
            await comeTo(at.page, { x: point.x, y: point.y + 90 });
            const r = await pressQuote(at, row, to, point);
            say(`${tag}: press at the quote's ${where}: ${r.text}`);
            note(r.good, `${tag}: press at ${where}`);
          });
      }

      // From the quote down to each end of the bar, then a press on it.
      const row = 147;
      for (const which of [0, 1])
        await fresh(variant, async ({ page, sent, deletes }) => {
          await restOn(page, row);
          const name = (await endButtons(page, row))[which];
          const button = `${barAt(row)} button[aria-label="${name}"]`;
          const from = await pointOn(page, quoteAt(row), "centre");
          await page.mouse.move(from.x, from.y, { steps: 8 });
          const to = await pointOn(page, button, "centre").catch(() => null);
          if (!to) {
            say(
              `${variant} bar, "${name}": gone with the pointer on the quote`,
            );
            note(false, `${variant} bar, "${name}" gone`);
            return;
          }
          const way = await travel(page, row, from, to);
          const before = await reactionsOf(page, row);
          sent.length = 0;
          await page.evaluate(() => (window.__copied = null));
          await page.mouse.down();
          await page.mouse.up();
          await wait(600);
          const after = await reactionsOf(page, row);
          let did;
          if (name.startsWith("React with"))
            did = before !== after && sent.length === 1;
          else if (name === "More")
            // A sheet on a narrow page.
            did =
              (await page.getByRole("menu").count()) +
                (await page.locator('[data-slot="action-sheet"]').count()) >
              0;
          else if (name === "Copy message ID")
            did = (await page.evaluate(() => window.__copied)) === hid(row);
          else if (name === "Delete message") did = deletes.join() === hid(row);
          else did = false;
          const tag = `${variant} bar, ${which ? "last" : "first"} button "${name}"`;
          say(
            `${tag}: ${way.lost} of ${way.steps} steps from the quote lost the bar, ${way.shown ? "shown" : "NOT SHOWN"} at the button, the press ${did ? "worked" : "DID NOTHING"}; reactions before [${before}] after [${after}]`,
          );
          note(way.lost === 0 && way.shown && did, tag);
        });
    }
  }
  if (errors.length) say(`page errors: ${errors.length}, first ${errors[0]}`);
};

// The own row's bar is up: the quote and the link of the row below must still be hit.
const hoverBelow = async (browser, w, h, note, say) => {
  const fresh = (fn) => onFresh(browser, w, h, { touch: false }, fn);
  for (const where of ["centre", "right end"])
    await fresh(async (at) => {
      const { page } = at;
      await restOn(page, 147);
      const quote = await taken(page, quoteAt(148));
      const link = await taken(page, linkAt(148));
      const own = await boxOf(page, rowAt(147));
      const bar = await boxOf(page, barAt(147));
      const next = await boxOf(page, rowAt(148));
      say(
        `own short row hovered: its bar ends ${Math.round(next.y - bar.y - bar.height)} px above the row below (row ${Math.round(own.height)} px); takes ${quote.by}/${quote.all} points of that row's quote, ${link.by}/${link.all} of its link`,
      );
      note(quote.by === 0 && link.by === 0, "row below covered");
      const point = await pointOn(page, quoteAt(148), where);
      const r = await pressQuote(at, 148, 116, point);
      say(`from the own row to the quote below, ${where}: ${r.text}`);
      note(r.good, `quote below at ${where}`);
    });
  await fresh(async ({ page }) => {
    await restOn(page, 147);
    const popup = page
      .waitForEvent("popup", { timeout: 5000 })
      .catch(() => null);
    const point = await pointOn(page, linkAt(148), "centre");
    await page.mouse.move(point.x, point.y, { steps: 12 });
    await page.mouse.down();
    await page.mouse.up();
    const opened = await popup;
    say(
      `from the own row to the link below: ${opened ? "it opened" : "NOTHING OPENED"}`,
    );
    note(!!opened, "link below");
    await opened?.close();
  });
};

// A coarse pointer: the bar comes with focus, so a link in the row is tapped first.
const hoverTouch = async (browser, w, h, note, say) => {
  const fresh = (fn) => onFresh(browser, w, h, { touch: true }, fn);
  let coarse = false;
  await fresh(async (at) => {
    const { page } = at;
    coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
    if (!coarse) {
      say("touch: this engine shows no coarse pointer here, not checked");
      return;
    }
    const r = await pressQuote(
      at,
      146,
      104,
      await pointOn(page, quoteAt(146), "centre"),
      true,
    );
    say(`touch, nothing focused, tap on h-146's quote: ${r.text}`);
    note(r.good, "touch: tap with nothing focused");
  });
  if (!coarse) return;
  await fresh(async ({ page }) => {
    // A mouse on such a page: the press focuses the quote, and that brings the bar before the release.
    const spot = await pointOn(page, quoteAt(146), "right end");
    const under = () =>
      page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        if (el?.closest('[role="toolbar"]')) return "the hover bar";
        return el?.closest('button[aria-label^="Reply to"]')
          ? "the quote"
          : `neither, ${el?.tagName}`;
      }, spot);
    await page.mouse.move(spot.x, spot.y, { steps: 4 });
    await wait(300);
    const first = await under();
    await page.mouse.down();
    await wait(200);
    const pressed = await under();
    await page.mouse.up();
    const went = await jumpedTo(page, 104);
    say(
      `touch page, mouse press on h-146's quote: under the pointer before the press ${first}, before the release ${pressed}; ${went ? "jumped" : "NO JUMP"}`,
    );
    note(went, "touch page: mouse press");
  });
  for (const [row, to, where] of [
    [147, 110, "centre"],
    [147, 110, "right end"],
    [148, 116, "centre"],
  ])
    await fresh(async (at) => {
      const { page } = at;
      const popup = page
        .waitForEvent("popup", { timeout: 5000 })
        .catch(() => null);
      const link = await pointOn(page, linkAt(147), "centre");
      await page.touchscreen.tap(link.x, link.y);
      await (await popup)?.close();
      await page.bringToFront();
      await wait(400);
      const state = await page.evaluate(
        (sel) =>
          document.querySelector(sel).contains(document.activeElement)
            ? "focus in the row"
            : "focus NOT in the row",
        rowAt(147),
      );
      const up = await barShown(page, 147);
      const t = await taken(page, quoteAt(row));
      const r = await pressQuote(
        at,
        row,
        to,
        await pointOn(page, quoteAt(row), where),
        true,
      );
      const tag = `touch, after a tap on h-147's link (${state}, its bar ${up ? "shown" : "not shown"}), tap on h-${row}'s quote at its ${where}`;
      say(`${tag}: the bar takes ${t.by}/${t.all} points; ${r.text}`);
      note(r.good && t.by === 0, `touch: h-${row} ${where}`);
    });
};

// A quoted row brought to the top, under the day label and, in a window not looked at, the unread banner. Shown, not
// judged: it says how much of the bar lies under them.
const hoverTop = async (browser, what, say) => {
  const at = await hoverPage(browser, 900, 700, {
    touch: false,
    ...(what === "unread banner" && {
      readAt: "2026-10-21T12:04:30Z",
      away: true,
      ready: rowAt(125),
    }),
  });
  const { context, page } = at;
  try {
    await list(
      page,
      (l, sel) => {
        for (let i = 0; i < 2; i++)
          l.scrollTop +=
            document.querySelector(sel).getBoundingClientRect().top -
            l.getBoundingClientRect().top;
      },
      rowAt(134),
    ).catch(async () => {
      await scrollUp(page, 1200);
    });
    await wait(1200);
    await list(
      page,
      (l, sel) => {
        l.scrollTop +=
          document.querySelector(sel).getBoundingClientRect().top -
          l.getBoundingClientRect().top;
      },
      rowAt(134),
    );
    await wait(1200);
    // Came with no bar at this point of the row, on both builds: what the page was told on the way.
    await page.evaluate(() => {
      const name = (el) =>
        !el
          ? "null"
          : el === document || el === window
            ? "document"
            : `${el.closest?.('[id^="message-"]')?.id.slice(8) ?? "no row"}/${el.closest?.('[role="toolbar"]') ? "bar " : ""}${el.tagName}${el.isConnected ? "" : " GONE"}`;
      window.__way = [];
      for (const type of ["pointerover", "pointerout", "scroll"])
        window.addEventListener(
          type,
          (e) =>
            window.__way.push(
              `${Math.round(performance.now() % 1e5)} ${type.replace("pointer", "")} ${name(e.target)}${type === "scroll" ? "" : ` from/to ${name(e.relatedTarget)}`}`,
            ),
          true,
        );
    });
    const first = await restOn(page, 134, 200);
    const way = await page.evaluate(() => window.__way.splice(0));
    say(
      `${what}: 200 px into the row the bar is ${first ? "shown" : "NOT SHOWN"}`,
    );
    if (!first) {
      say(`${what}: on the way: ${way.slice(-14).join("; ")}`);
      const r = await boxOf(page, rowAt(134));
      await page.mouse.move(r.x + 200, r.y + r.height + 40, { steps: 3 });
      await wait(300);
      await page.mouse.move(r.x + 200, r.y + r.height - 8, { steps: 3 });
      say(
        `${what}: out of the row and back: ${(await barShown(page, 134)) ? "shown" : "NOT SHOWN"}`,
      );
      await page.mouse.move(r.x + 200, r.y + r.height + 40, { steps: 30 });
      await wait(300);
      await page.mouse.move(r.x + 200, r.y + r.height - 8, { steps: 30 });
      say(
        `${what}: the same, slowly: ${(await barShown(page, 134)) ? "shown" : "NOT SHOWN"}`,
      );
    }
    if (!(await restOn(page, 134))) {
      say(`${what}: NO BAR from the gutter`);
      return;
    }
    const found = await page.evaluate((sel) => {
      const bar = document.querySelector(sel).getBoundingClientRect();
      const list = document.querySelector("[data-message-scroller]");
      const label = document.querySelector(
        '[data-message-scroller] ~ [data-visible="true"]',
      );
      const banner = [...document.querySelectorAll("button")]
        .find((b) => b.textContent.trim().startsWith("Mark as read"))
        ?.closest('[role="status"]');
      const edge = Math.max(
        list.getBoundingClientRect().top,
        ...[label, banner].flatMap((e) =>
          e ? [e.getBoundingClientRect().bottom] : [],
        ),
      );
      return {
        under: `${label ? "day label" : ""}${banner ? " banner" : ""}`.trim(),
        height: Math.round(bar.height),
        hidden: Math.round(Math.max(0, edge - bar.top)),
      };
    }, barAt(134));
    say(
      `top row, ${what} (there: ${found.under || "neither"}): ${found.hidden} of the bar's ${found.height} px lie under it`,
    );
  } finally {
    await context.close();
  }
};

// How much of a row's own words its bar lies on, letter by letter.
const wordsUnder = (page, n) =>
  page.evaluate(
    ([row, bar, text]) => {
      const b = document.querySelector(bar).getBoundingClientRect();
      const walk = document.createTreeWalker(
        document.querySelector(row),
        NodeFilter.SHOW_TEXT,
      );
      const letters = [];
      while (walk.nextNode()) {
        const t = walk.currentNode;
        const own = t.data.trim();
        // Not the avatar's letter.
        if (
          own.length < 3 ||
          !(text.includes(own) || own.includes("127.0.0.1"))
        )
          continue;
        if (t.parentElement.closest('[role="toolbar"]')) continue;
        for (let i = 0; i < t.data.length; i++) {
          const range = document.createRange();
          range.setStart(t, i);
          range.setEnd(t, i + 1);
          const c = range.getBoundingClientRect();
          if (!c.width || !t.data[i].trim()) continue;
          const x = Math.min(c.right, b.right) - Math.max(c.left, b.left);
          const y = Math.min(c.bottom, b.bottom) - Math.max(c.top, b.top);
          letters.push({
            top: Math.round(c.top),
            high: Math.round(c.height),
            under: x > c.width / 2 && y > 0 ? Math.round(y) : 0,
          });
        }
      }
      const first = Math.min(...letters.map((l) => l.top));
      const line = letters.filter((l) => l.top - first < 4);
      const under = line.filter((l) => l.under);
      return `${new Set(letters.map((l) => l.top)).size} line(s), ${letters.length} letters; first line ${line.length}, of them ${under.length} partly under the bar, by ${Math.max(0, ...under.map((l) => l.under))} of ${line[0]?.high} px; other lines ${letters.filter((l) => l.under).length - under.length}`;
    },
    [rowAt(n), barAt(n), HOVER_ROWS[n].text],
  );

const hoverPicture = async (browser, theme, w, h, n, what, say) => {
  const side = process.env.BUILD === "released" ? "before" : "after";
  const at = await hoverPage(browser, w, h, { touch: false, theme });
  const { context, page } = at;
  try {
    await homeAgain(page);
    await restOn(page, n);
    await wait(300);
    say(`${what}: ${await wordsUnder(page, n)}`);
    await says(page, `hover ${what} ${theme} ${w}x${h}`);
    const scroller = await boxOf(page, "[data-message-scroller]");
    const row = await boxOf(page, rowAt(n));
    await page.screenshot({
      path: `${process.env.SHOTS}/hover-${side}-${what}-${theme}-${w}x${h}.png`,
      clip: {
        x: scroller.x,
        y: row.y - 40,
        width: scroller.width,
        height: row.height + 56,
      },
    });
  } finally {
    await context.close();
  }
};

cases.HOVER = async (browser) => {
  const wrong = [];
  const say = (line) =>
    console.log(`  hover ${process.env.BUILD} ${engineName} ${line}`);
  const run = async (tag, fn) => {
    const note = (good, what) => {
      if (!good) wrong.push(`${tag} ${what}`);
    };
    try {
      await fn(note, (line) => say(`${tag}: ${line}`));
    } catch (e) {
      say(`${tag}: ERROR ${String(e.message).split("\n")[0].slice(0, 200)}`);
      wrong.push(`${tag} (error)`);
    }
  };
  for (const [w, h] of [
    [900, 700],
    [390, 844],
  ]) {
    await run(`mouse ${w}x${h}`, (n, s) => hoverMouse(browser, w, h, n, s));
    await run(`below ${w}x${h}`, (n, s) => hoverBelow(browser, w, h, n, s));
  }
  await run("touch 390x844", (n, s) => hoverTouch(browser, 390, 844, n, s));
  for (const what of ["day label", "unread banner"])
    await run(`top ${what}`, (n, s) => hoverTop(browser, what, s));
  if (engineName === "chromium" && process.env.SHOTS)
    for (const theme of ["light", "dark"])
      for (const [w, h] of [
        [900, 700],
        [390, 844],
      ])
        for (const [n, what] of [
          [146, "long"],
          [147, "own"],
        ])
          await run(`picture ${theme} ${w}x${h}`, (_, s) =>
            hoverPicture(browser, theme, w, h, n, what, s),
          );
  return {
    bad: wrong.length > 0,
    text: wrong.length
      ? `${wrong.length} wrong: ${wrong.join("; ")}`
      : "every check as expected",
  };
};
// A jump that fails, "Try again" and "Jump to present", released beside the change: what is said and how often, what
// moves, what the unread state is, and where the focus goes. Bad is what the change is meant to put right or must keep.
const SAID = {
  target: "Couldn't jump to that message.",
  present: "Couldn't load the newest messages.",
};
const toasts = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-sonner-toast]")]
      .filter(
        (t) => t.dataset.removed !== "true" && t.dataset.visible !== "false",
      )
      .map((t) => t.innerText.trim().split("\n")[0]),
  );
const told = (seen) =>
  seen.length ? seen.map((t) => `"${t}"`).join(" + ") : "nothing";
// Does something that asks for messages of that kind, and lets the answer be good or not come.
const answered = async (page, net, kind, good, act) => {
  net.gate = kind;
  net.answer = null;
  await act();
  await until(() => net.answer, `no request for ${kind}`);
  await wait(400);
  net.gate = null;
  const answer = net.answer;
  net.answer = null;
  answer(good);
  await wait(1500);
};
const topOf = (page) => list(page, (l) => Math.round(l.scrollTop));
const jumpAway = async (page) => {
  await page.locator(quoteAt(149)).click({ position: { x: 25, y: 6 } });
};
const presentButton = (page) =>
  page.getByRole("button", { name: "Jump to present" });
const retryButton = (page) => page.getByRole("button", { name: "Try again" });
const listFocus = (page) =>
  list(page, (l) => {
    const s = getComputedStyle(l);
    return `tabindex ${l.getAttribute("tabindex") ?? "none"}, outline ${s.outlineStyle === "none" || s.outlineWidth === "0px" ? "none" : `${s.outlineWidth} ${s.outlineStyle}`}`;
  });
// The focus is in the list: arrows scroll it, it keeps it when the window goes and comes back, Tab goes on inside, and
// then the list can no longer be focused.
const keyboardGoesOn = async (page, key, tag, note, say) => {
  const at = await focused(page);
  say(`${tag}: focus ${at}; list ${await listFocus(page)}`);
  note(at === "the list", `${tag}: focus`);
  const from = await topOf(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press(key);
  await wait(700);
  const by = (await topOf(page)) - from;
  say(`${tag}: three times ${key} scrolled ${by} px`);
  note(key === "ArrowUp" ? by < 0 : by > 0, `${tag}: arrows`);
  // Headless pages keep the window's focus, so its loss is told to the list as a browser tells it.
  const away = await list(page, async (l) => {
    if (document.activeElement !== l) return "not in the list";
    l.dispatchEvent(new FocusEvent("blur"));
    await new Promise((r) => setTimeout(r, 50));
    return `focus ${document.activeElement === l ? "still in the list" : "LOST"}, tabindex ${l.getAttribute("tabindex") ?? "none"}`;
  });
  say(`${tag}: the window goes and comes back (made up): ${away}`);
  note(away === "focus still in the list, tabindex -1", `${tag}: window`);
  await page.keyboard.press("Tab");
  await wait(200);
  const next = await page.evaluate(() => {
    const el = document.activeElement;
    const l = document.querySelector("[data-message-scroller]");
    return `${el === document.body ? "the page body" : `${el.tagName} "${(el.getAttribute("aria-label") ?? el.textContent).trim().slice(0, 40)}"`}, ${el !== l && l.contains(el) ? "in the list" : "not in the list"}`;
  });
  const left = await list(page, (l) => l.getAttribute("tabindex") ?? "none");
  say(`${tag}: Tab goes to ${next}; list's tabindex then ${left}`);
  note(left === "none", `${tag}: tabindex stays`);
};
const failPicture = async (page, name) => {
  if (engineName !== "chromium" || !process.env.SHOTS) return;
  await page.mouse.move(2, 2);
  await wait(400);
  await says(page, name);
  await page.screenshot({
    path: `${process.env.SHOTS}/jump-${process.env.BUILD === "released" ? "before" : "after"}-${name}.png`,
  });
};

// How far the toast is above "Jump to present".
const clearOfButton = async (page, what, note, say) => {
  if (!(await presentButton(page).isVisible())) return;
  const box = await presentButton(page).boundingBox();
  const card = await page
    .locator('[data-sonner-toast][data-removed="false"]')
    .first()
    .boundingBox({ timeout: 1000 })
    .catch(() => null);
  const gap = card && Math.round(box.y - (card.y + card.height));
  say(
    `${what}: ${card ? `toast ${gap} px above the button` : "no toast beside the button"}`,
  );
  note(!card || gap >= 0, `${what}: the toast covers the button`);
};
// The reader's jumps that fail.
const jumpFails = async (at, tag, note, say) => {
  const { page, net } = at;
  const twice = async (what, kind, act, words) => {
    const before = await places(page);
    const top = await topOf(page);
    for (let i = 0; i < 2; i++) await answered(page, net, kind, false, act);
    const seen = await toasts(page);
    const by = movedBy(before, await places(page));
    say(
      `${what} fails twice: says ${told(seen)}; rows in view moved ${by} px, scrollTop by ${(await topOf(page)) - top}`,
    );
    note(told(seen) === `"${words}"`, `${what}: said`);
    note(by === 0, `${what}: moved`);
    await clearOfButton(page, what, note, say);
  };
  await twice(
    "a jump in the channel",
    "around",
    () => jumpAway(page),
    SAID.target,
  );
  await failPicture(page, `target-${tag}`);
  await jumpAway(page);
  await must(page, hid(5));
  await wait(1500);
  const left = await toasts(page);
  say(`then the same jump gets there: says ${told(left)}`);
  note(!left.length, "the same jump gets there: a toast is left");
  await twice(
    "Jump to present",
    "newest",
    () => presentButton(page).click(),
    SAID.present,
  );
  await failPicture(page, `present-${tag}`);
  await presentButton(page).click();
  await must(page, hid(149));
  await wait(1500);
  say(
    `then Jump to present gets there: ${await fromBottom(page)} px from the end, says ${told(await toasts(page))}`,
  );
};
// What the toasts look like in every frame until it is stopped, one entry a change.
const watchToasts = async (page) => {
  await page.evaluate(() => {
    const log = (window.__toasts = []);
    const from = performance.now();
    const names = new Map();
    const look = () => {
      if (window.__toasts !== log) return;
      const on = [...document.querySelectorAll("[data-sonner-toast]")].flatMap(
        (t) => {
          if (!names.has(t)) names.set(t, "ABCDEFGHIJ"[names.size] ?? "?");
          const o = Number(getComputedStyle(t).opacity);
          const r = t.getBoundingClientRect();
          return o > 0.05
            ? [
                {
                  who: names.get(t),
                  leaving: t.dataset.removed === "true",
                  y: Math.round(r.bottom),
                },
              ]
            : [];
        },
      );
      const at = Math.round(performance.now() - from);
      const key = JSON.stringify(on);
      if (log.at(-1)?.key !== key) log.push({ key, at, on });
      requestAnimationFrame(look);
    };
    look();
  });
  return async () => {
    const log = await page.evaluate(() => {
      const log = window.__toasts;
      window.__toasts = null;
      return log;
    });
    // The new toast's way to its place: up as it comes in, and never away from it again.
    const last = log.at(-1).on.at(-1)?.who;
    const way = log.flatMap((e) =>
      e.on.filter((t) => t.who === last).map((t) => ({ at: e.at, y: t.y })),
    );
    const turns = way
      .slice(1)
      .map((p, i) => p.y - way[i].y)
      .filter((d) => d !== 0);
    const rest = way.at(-1)?.y;
    return {
      on: log.at(-1).on.length,
      fresh: new Set(log.flatMap((e) => e.on.map((t) => t.who))).size > 1,
      both: log.reduce(
        (sum, e, i) =>
          sum + (e.on.length > 1 ? (log[i + 1]?.at ?? e.at) - e.at : 0),
        0,
      ),
      jumped: turns.some((d) => d > 0) && turns.some((d) => d < 0),
      text: `${log
        .filter(
          (e, i) =>
            i === 0 ||
            e.on.map((t) => t.who + t.leaving).join() !==
              log[i - 1].on.map((t) => t.who + t.leaving).join(),
        )
        .map(
          (e) =>
            `${e.at} ms ${e.on.map((t) => `${t.who}${t.leaving ? " leaving" : ""} at ${t.y}`).join(" + ") || "none"}`,
        )
        .join(
          ", ",
        )}; ${last ?? "none"} rests at ${rest}, its steps ${turns.slice(0, 12).join(" ") || "none"}`,
    };
  };
};
// The same jump again after it failed: its old toast goes, a new failure is seen as new, and arriving leaves none.
const jumpAgain = async (browser, w, h, what, note, say) => {
  const { page, net, context } = await open(browser, PORT, w, h, {
    serveAfter: true,
    touch: false,
  });
  try {
    const present = what === "Jump to present";
    const kind = present ? "newest" : "around";
    const words = present ? SAID.present : SAID.target;
    if (present) {
      await jumpAway(page);
      await must(page, hid(5));
      await wait(1500);
    }
    const act = () => (present ? presentButton(page).click() : jumpAway(page));
    net.failing = kind;
    await act();
    await wait(1500);
    const once = async (label, press) => {
      const stop = await watchToasts(page);
      await press();
      await wait(1800);
      const seen = await stop();
      const now = await toasts(page);
      say(
        `${what}, ${label}: ${seen.text}; both for ${seen.both} ms; then says ${told(now)}`,
      );
      note(
        told(now) === `"${words}"` && seen.on === 1,
        `${what}, ${label}: said once`,
      );
      note(seen.fresh, `${what}, ${label}: not seen as new`);
      note(!seen.jumped, `${what}, ${label}: the new one jumps`);
    };
    await once("fails again at once", act);
    await once("fails again after 1 s", async () => {
      net.failing = null;
      net.gate = kind;
      net.answer = null;
      await act();
      await until(() => net.answer, "not asked");
      await wait(1000);
      net.gate = null;
      net.answer(false);
      net.failing = kind;
    });
    // Two presses in a row, each failing at once. The toast need not leave the screen here, only be there after it.
    const stop = await watchToasts(page);
    await act();
    await act();
    await wait(1800);
    const seen = await stop();
    const two = await toasts(page);
    say(
      `${what}, two quick presses that fail: ${seen.text}; both for ${seen.both} ms; then says ${told(two)}`,
    );
    note(
      told(two) === `"${words}"` && seen.on === 1,
      `${what}, two quick presses`,
    );
    net.failing = null;
    await act();
    await must(page, hid(present ? 149 : 5));
    await wait(1800);
    const left = await toasts(page);
    say(`${what}, gets there at last: says ${told(left)}`);
    note(!left.length, `${what}, gets there: a toast is left`);
  } finally {
    await context.close();
  }
};
// From another channel, with unread messages in the one it goes to.
const jumpFromOther = async (browser, w, h, good, note, say) => {
  const at = await open(browser, PORT, w, h, {
    serveAfter: true,
    touch: false,
    readAt: "2026-10-21T12:04:30Z",
    ready: "[data-message-scroller]",
  });
  const { page, net, context } = at;
  try {
    const reads = [];
    page.on("request", (r) => {
      if (r.method() !== "GET" && /read/.test(new URL(r.url()).pathname))
        reads.push(r.method());
    });
    await store(page, { type: "SET_ACTIVE_CHANNEL", channelId: "ch-random" });
    await page
      .locator('[id^="message-r-"]')
      .first()
      .waitFor({ state: "attached", timeout: 8000 });
    await wait(900);
    reads.length = 0;
    await page.evaluate((id) => (window.__jump = id), hid(5));
    await answered(page, net, "around", good, () =>
      store(page, { type: "SET_ACTIVE_CHANNEL", channelId: "ch-general" }),
    );
    await wait(1000);
    const seen = await toasts(page);
    const end = await fromBottom(page);
    const there = await page.locator(rowAt(5)).count();
    const state = await page.evaluate(async () => {
      const s = (
        await import("/src/stores/chat-store.ts")
      ).useChatStore.getState();
      const last = s.messages.at(-1);
      const read = s.readStates["ch-general"];
      return `newest loaded ${last?.id}, ${read && last && Date.parse(read) >= Date.parse(last.created_at) ? "read to the end" : "not read to the end"}, saved place ${s.scrollPositions["ch-general"] ?? "none"}, jump ${window.__jump === null ? "taken" : "still pending"}`;
    });
    const banner = await page
      .getByRole("button", { name: "Mark as read" })
      .count();
    say(
      `from another channel, ${good ? "gets there" : "fails"}: says ${told(seen)}; ${end} px from the end, h-005 ${there ? "shown" : "not shown"}; ${state}; unread banner ${banner ? "shown" : "none"}; ${reads.length} read requests`,
    );
    if (good) {
      note(!seen.length && there, "from another channel, good");
    } else {
      note(told(seen) === `"${SAID.target}"`, "from another channel: said");
      note(end <= 1 && !there, "from another channel: place");
    }
  } finally {
    await context.close();
  }
};
// The opening itself fails while a jump waits for it: the row speaks, and "Try again" goes on to the target.
const openingFails = async (browser, w, h, note, say) => {
  const at = await open(browser, PORT, w, h, {
    serveAfter: true,
    touch: false,
    gate: "newest",
    ready: false,
    jump: hid(5),
  });
  const { page, net, context } = at;
  try {
    await until(() => net.answer, "the opening was not asked for");
    await wait(800);
    net.answer(false);
    await wait(1500);
    const row = await page.getByText(ROW_TEXT, { exact: true }).count();
    const first = await toasts(page);
    net.gate = null;
    await retryButton(page).click();
    await must(page, hid(5));
    await wait(1500);
    const after = await toasts(page);
    say(
      `opening fails with a jump waiting: row ${row ? "shown" : "NOT shown"}, says ${told(first)}; Try again: h-005 there, row ${(await page.getByText(ROW_TEXT, { exact: true }).count()) ? "STILL THERE" : "gone"}, says ${told(after)}`,
    );
    note(row === 1 && !first.length && !after.length, "opening with a jump");
  } finally {
    await context.close();
  }
};
// To a failed load at an edge: "before" from the end, "after" from a jump far up.
const toFailedEdge = async (page, net, kind) => {
  if (kind === "after") {
    await jumpAway(page);
    await must(page, hid(5));
    await wait(1500);
  }
  net.answer = null;
  net.gate = kind;
  for (let i = 0; i < 60 && !net.answer; i++)
    await wheel(page, kind === "after" ? 500 : -500, 150);
  await until(() => net.answer, `no request for ${kind}`);
  await wait(500);
  const answer = net.answer;
  net.answer = null;
  answer(false);
  await retryButton(page).waitFor();
  await wait(1000);
};
const edgeRetry = async (browser, w, h, kind, how, note, say) => {
  const at = await open(browser, PORT, w, h, {
    serveAfter: true,
    touch: how === "tap",
  });
  const { page, net, context, errors } = at;
  const tag = `Try again, ${kind === "after" ? "newer" : "older"}, by ${how}`;
  try {
    await toFailedEdge(page, net, kind);
    const act = async () => {
      if (how === "keyboard") return page.keyboard.press("Enter");
      if (how === "tap") return retryButton(page).tap();
      return retryButton(page).click();
    };
    if (how === "keyboard") {
      await retryButton(page).focus();
      let during = "";
      await answered(page, net, kind, false, async () => {
        await act();
        await wait(300);
        during = await focused(page);
      });
      const after = await focused(page);
      say(
        `${tag}: fails again: focus while it tries ${during}, after ${after}`,
      );
      note(
        during.startsWith("a button") && after === 'a button, "Try again"',
        `${tag}: focus kept`,
      );
    }
    let before;
    await answered(page, net, kind, true, async () => {
      await act();
      await wait(300);
      before = await places(page);
    });
    await page
      .getByText(ROW_TEXT, { exact: true })
      .waitFor({ state: "detached", timeout: 20_000 });
    await wait(800);
    const now = await places(page);
    // At the top, the first row's day label and header may change with what came above it.
    if (kind === "before") delete before[Object.keys(before)[0]];
    const by = movedBy(before, now);
    say(
      `${tag}: gets through: rows in view moved ${by} px; says ${told(await toasts(page))}`,
    );
    note(by === 0, `${tag}: moved`);
    if (how === "keyboard")
      await keyboardGoesOn(
        page,
        kind === "after" ? "ArrowDown" : "ArrowUp",
        tag,
        note,
        say,
      );
    else {
      const to = await focused(page);
      if (how === "mouse") await page.keyboard.press("Shift");
      await wait(200);
      const look = await listFocus(page);
      say(
        `${tag}: focus ${to}; list ${look}${how === "mouse" ? " after a key" : ""}`,
      );
      note(
        to === "the list" && look.endsWith("outline none"),
        `${tag}: focus, no ring`,
      );
    }
    if (errors.length) say(`page errors: ${errors.length}, first ${errors[0]}`);
  } finally {
    await context.close();
  }
};
const presentByHand = async (browser, w, h, how, note, say) => {
  const { page, context } = await open(browser, PORT, w, h, {
    serveAfter: true,
    touch: how === "tap",
  });
  try {
    await jumpAway(page);
    await must(page, hid(5));
    await wait(1500);
    if (how === "tap") await presentButton(page).tap();
    else await presentButton(page).click();
    await must(page, hid(149));
    await wait(1500);
    const to = await focused(page);
    if (how === "mouse") await page.keyboard.press("Shift");
    await wait(200);
    const look = await listFocus(page);
    const end = await fromBottom(page);
    say(
      `Jump to present by ${how}: ${end} px from the end, focus ${to}; list ${look}`,
    );
    note(
      end <= 1 && look.endsWith("outline none") && !/TEXTAREA|INPUT/.test(to),
      `Jump to present by ${how}`,
    );
  } finally {
    await context.close();
  }
};
const presentByKey = async (browser, w, h, note, say) => {
  const { page, context } = await open(browser, PORT, w, h, {
    serveAfter: true,
    touch: false,
  });
  try {
    await jumpAway(page);
    await must(page, hid(5));
    await wait(1500);
    await presentButton(page).focus();
    await page.keyboard.press("Enter");
    await must(page, hid(149));
    await wait(1500);
    const end = await fromBottom(page);
    say(
      `Jump to present by keyboard: ${end} px from the end, button ${(await presentButton(page).count()) ? "STILL THERE" : "gone"}`,
    );
    note(end <= 1, "Jump to present by keyboard: place");
    await keyboardGoesOn(
      page,
      "ArrowUp",
      "Jump to present by keyboard",
      note,
      say,
    );
  } finally {
    await context.close();
  }
};

// A jump to a message fails, then "Jump to present" twice, with real clicks beside the toast, then it gets there. Tall:
// over a composer with a reply and many lines, which puts the button above the bottom third of the page.
const lostThenPresent = async (browser, w, h, tall, note, say) => {
  const { page, net, context } = await open(browser, PORT, w, h, {
    serveAfter: true,
    touch: false,
  });
  const name = tall ? "tall composer" : "a message, then the present";
  try {
    await jumpAway(page);
    await must(page, hid(5));
    await wait(1500);
    if (tall) {
      await page.locator(rowAt(5)).hover({ position: { x: 90, y: 10 } });
      await page
        .locator(barAt(5))
        .getByRole("button", { name: "Reply", exact: true })
        .click();
      await page
        .locator("textarea")
        .fill(Array.from({ length: 12 }, (_, i) => `item ${i + 1}`).join("\n"));
      await wait(800);
      const box = await presentButton(page).boundingBox();
      const bottom = Math.round(box.y + box.height);
      say(
        `${name}: the button ends at ${bottom} of ${h}, bottom third from ${Math.round((h * 2) / 3)}`,
      );
      if (bottom >= (h * 2) / 3) throw new Error("the composer is not tall");
    }
    // Only rows near the view are in the page, so the list is taken there step by step.
    for (let i = 0; i < 40 && !(await page.locator(quoteAt(13)).count()); i++) {
      await list(page, (l) => (l.scrollTop += 150));
      await wait(150);
    }
    await page.locator(quoteAt(13)).scrollIntoViewIfNeeded({ timeout: 5000 });
    await wait(1200);
    const before = await places(page);
    const top = await topOf(page);
    const still = async (what, words) => {
      const seen = await toasts(page);
      const by = movedBy(before, await places(page));
      const scrolled = (await topOf(page)) - top;
      say(
        `${name}, ${what}: says ${told(seen)}; rows in view moved ${by} px, scrollTop by ${scrolled}`,
      );
      note(told(seen) === `"${words}"`, `${name}, ${what}: said`);
      note(by === 0 && scrolled === 0, `${name}, ${what}: moved`);
      await clearOfButton(page, `${name}, ${what}`, note, say);
    };
    await answered(page, net, "around", false, () =>
      page.locator(quoteAt(13)).click({ position: { x: 25, y: 6 } }),
    );
    await still("the message fails", SAID.target);
    const press = () => presentButton(page).click({ timeout: 5000 });
    for (const time of ["first", "second"]) {
      await answered(page, net, "newest", false, press);
      await still(`the present fails, ${time} time`, SAID.present);
    }
    if (tall) await failPicture(page, `tall-light-${w}x${h}`);
    await press();
    await must(page, hid(149));
    await wait(1500);
    const left = await toasts(page);
    say(
      `${name}, the present gets there: ${await fromBottom(page)} px from the end, says ${told(left)}`,
    );
    note(!left.length, `${name}, gets there: a toast is left`);
  } finally {
    await context.close();
  }
};
cases.JUMPF = async (browser) => {
  const wrong = [];
  const jobs = [];
  const add = (tag, fn) =>
    jobs.push(async () => {
      const note = (good, what) => {
        if (!good) wrong.push(`${tag} ${what}`);
      };
      const say = (line) =>
        console.log(
          `  jumpf ${process.env.BUILD} ${engineName} ${tag}: ${line}`,
        );
      try {
        await fn(note, say);
      } catch (e) {
        say(`ERROR ${String(e.message).split("\n")[0].slice(0, 200)}`);
        wrong.push(`${tag} (error)`);
      }
    });
  for (const [w, h] of [
    [900, 700],
    [390, 844],
  ])
    for (const theme of ["light", "dark"])
      add(`${theme} ${w}x${h}`, async (n, s) => {
        const at = await open(browser, PORT, w, h, {
          theme,
          serveAfter: true,
          touch: false,
        });
        try {
          await jumpFails(at, `${theme}-${w}x${h}`, n, s);
          if (at.errors.length)
            s(`page errors: ${at.errors.length}, first ${at.errors[0]}`);
        } finally {
          await at.context.close();
        }
      });
  for (const [w, h] of [
    [900, 700],
    [390, 844],
  ]) {
    const size = `${w}x${h}`;
    add(size, (n, s) => jumpFromOther(browser, w, h, false, n, s));
    add(size, (n, s) => openingFails(browser, w, h, n, s));
    add(size, (n, s) => presentByKey(browser, w, h, n, s));
    for (const kind of ["before", "after"])
      add(size, (n, s) => edgeRetry(browser, w, h, kind, "keyboard", n, s));
  }
  add("900x700", (n, s) => jumpFromOther(browser, 900, 700, true, n, s));
  for (const kind of ["before", "after"]) {
    add("900x700", (n, s) => edgeRetry(browser, 900, 700, kind, "mouse", n, s));
    add("390x844", (n, s) => edgeRetry(browser, 390, 844, kind, "tap", n, s));
  }
  add("900x700", (n, s) => presentByHand(browser, 900, 700, "mouse", n, s));
  add("390x844", (n, s) => presentByHand(browser, 390, 844, "tap", n, s));
  for (const what of ["a jump in the channel", "Jump to present"]) {
    add("900x700", (n, s) => jumpAgain(browser, 900, 700, what, n, s));
    add("390x844", (n, s) => jumpAgain(browser, 390, 844, what, n, s));
  }
  add("900x700", (n, s) => lostThenPresent(browser, 900, 700, false, n, s));
  for (const tall of [false, true])
    add("390x844", (n, s) => lostThenPresent(browser, 390, 844, tall, n, s));
  for (const job of jobs) await job();
  return {
    bad: wrong.length > 0,
    text: wrong.length
      ? `${wrong.length} wrong: ${wrong.join("; ")}`
      : "every check as expected",
  };
};
// Why a row now and then comes without its bar: a mouse goes from a row with a header up into the row above, over the
// header's time or beside it. Printed: which element the pointer was on last, whether it is still in the page at the
// next pointerover, what was taken out and put in meanwhile, and whether the bar comes. Changes nothing.
const barWay = async (browser, w, h, gap, say) => {
  const { page, context } = await hoverPage(browser, w, h, { touch: false });
  try {
    await page.evaluate(() => {
      const kind = (el) =>
        !el
          ? "null"
          : el.nodeType !== 1
            ? "text"
            : `${el.closest?.('[id^="message-"]')?.id.slice(8) ?? "-"} ${el.closest?.("time") ? "time " : ""}${el.tagName}`;
      window.__swap = [];
      let last = null;
      let label = "";
      let outs = 0;
      new MutationObserver((list) => {
        for (const m of list)
          for (const n of m.removedNodes)
            if (last && n.contains(last))
              window.__swap.push(
                `the ${n.nodeName} under the pointer was taken out of ${m.target.nodeName}, put in there: ${
                  list
                    .filter((x) => x.target === m.target)
                    .flatMap((x) => [...x.addedNodes].map((a) => a.nodeName))
                    .join(" ") || "nothing"
                }`,
              );
      }).observe(document.body, { childList: true, subtree: true });
      window.addEventListener("pointerout", () => outs++, true);
      window.addEventListener(
        "pointerover",
        (e) => {
          window.__swap.push(
            `over ${kind(e.target)}, before that ${last ? label : "nothing"}${last ? (last.isConnected ? " (in the page)" : " (GONE)") : ""}, ${outs ? "told of leaving it" : "NOT told of leaving it"}, comes from ${kind(e.relatedTarget)}`,
          );
          last = e.target;
          label = kind(last);
          outs = 0;
        },
        true,
      );
    });
    const go = async (n, how) => {
      const above = n - 1;
      await page.mouse.move(2, 2);
      await wait(500);
      await list(
        page,
        (l, sel) => {
          l.scrollTop +=
            document.querySelector(sel).getBoundingClientRect().top -
            l.getBoundingClientRect().top -
            250;
        },
        rowAt(n),
      );
      await wait(700);
      const time = await boxOf(page, `${rowAt(n)} time`);
      const row = await boxOf(page, rowAt(above));
      const from =
        how === "beside the time"
          ? { x: time.x + time.width + 60, y: time.y + time.height / 2 }
          : { x: time.x + time.width / 2, y: time.y + time.height / 2 };
      await page.evaluate(() => (window.__swap.length = 0));
      await page.mouse.move(from.x, from.y);
      if (gap) await wait(gap);
      await page.mouse.move(from.x, row.y + row.height - 8);
      const shown = await barShown(page, above);
      await page.mouse.move(from.x + 4, row.y + row.height - 9);
      const later = await barShown(page, above);
      await wait(400);
      const kept = await page.locator(barAt(n)).count();
      const seen = await page.evaluate(() => window.__swap.splice(0));
      if (!shown || (n === 141 && how === "over the time"))
        say(
          `${how}, h-${n} to h-${above}: bar ${shown ? "shown" : "MISSING"}, after 4 px more ${later ? "shown" : "MISSING"}; h-${n}'s own bar ${kept ? "STAYS mounted" : "gone"} | ${seen.join("; ")}`,
        );
      return `${gap} ms, ${how}: ${shown ? "shown" : "MISSING"}${kept ? " and the old bar STAYS" : ""}`;
    };
    const found = [];
    for (const n of [141, 135, 132, 129]) {
      if (!(await page.locator(rowAt(n)).count())) {
        await list(page, (l) => (l.scrollTop -= 700));
        await wait(900);
      }
      found.push(await go(n, "beside the time"));
      found.push(await go(n, "over the time"));
      found.push(await go(n, "over the time again"));
    }
    return found;
  } finally {
    await context.close();
  }
};
cases.BARCAUSE = async (browser) => {
  const all = [];
  for (const gap of [0, 8, 16, 32, 64, 120])
    for (const [w, h] of [
      [900, 700],
      [390, 844],
    ])
      all.push(
        ...(await barWay(browser, w, h, gap, (line) =>
          console.log(
            `  barcause ${engineName} ${w}x${h} after ${gap} ms: ${line}`,
          ),
        )),
      );
  const sum = {};
  for (const x of all) sum[x] = (sum[x] ?? 0) + 1;
  return {
    bad: false,
    text: Object.entries(sum)
      .map(([k, v]) => `${k} ${v}`)
      .join(", "),
  };
};
// A hover bar after the header's time was hovered, released beside the change: the bar for every stop, the time's box
// and the header's before and after its first hover, its tooltip on a first hover, and one first hover over every other
// thing in a row on the way to the row above. Bad is a bar that is missing or stays, a box that changes, a wrong text.
const DATE_TIP = '[data-slot="tooltip-content"]';
const bringTo = async (page, n) => {
  await page.mouse.move(2, 2);
  for (let i = 0; i < 12 && !(await page.locator(rowAt(n)).count()); i++) {
    await list(page, (l) => (l.scrollTop -= 500));
    await wait(500);
  }
  await list(
    page,
    (l, sel) => {
      l.scrollTop +=
        document.querySelector(sel).getBoundingClientRect().top -
        l.getBoundingClientRect().top -
        140;
    },
    rowAt(n),
  );
  await wait(900);
};
const timeBoxes = (page, n) =>
  page.evaluate((sel) => {
    const t = document.querySelector(`${sel} time[aria-label]`);
    const b = (el) => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height].join(" ");
    };
    return `time ${b(t)}, header ${b(t.parentElement)}, row ${b(document.querySelector(sel))}`;
  }, rowAt(n));
const firstTip = async (page, n, how, note, say) => {
  await bringTo(page, n);
  const sel = `${rowAt(n)} time[aria-label]`;
  const before = await timeBoxes(page, n);
  const b = await boxOf(page, sel);
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  if (how === "a path that ends on it") {
    await page.mouse.move(at.x + 90, at.y + 50);
    await page.mouse.move(at.x, at.y, { steps: 12 });
  } else await page.mouse.move(at.x, at.y);
  const from = Date.now();
  let tip = null;
  for (let i = 0; Date.now() - from < 2500 && !tip; i++) {
    if (how === "small moves on it" && i < 20)
      await page.mouse.move(at.x + (i % 3), at.y);
    tip = await page.evaluate((s) => {
      const el = [...document.querySelectorAll(s)].at(-1);
      return el && getComputedStyle(el).visibility !== "hidden"
        ? el.firstChild.textContent
        : null;
    }, DATE_TIP);
    await wait(30);
  }
  const ms = Date.now() - from;
  await wait(400);
  const armed = await timeBoxes(page, n);
  const label = await page.locator(sel).first().getAttribute("aria-label");
  const place = tip
    ? await page.evaluate(
        ([s, t]) => {
          const r = [...document.querySelectorAll(s)]
            .at(-1)
            .getBoundingClientRect();
          const o = document.querySelector(t).getBoundingClientRect();
          return `${Math.round(r.x + r.width / 2 - o.x - o.width / 2)} px off its middle, ${Math.round((o.y - r.bottom) * 10) / 10} px above`;
        },
        [DATE_TIP, sel],
      )
    : "";
  await page.mouse.move(2, 2);
  await wait(500);
  const left = await page.locator(DATE_TIP).count();
  const after = await timeBoxes(page, n);
  const same = before === armed && before === after;
  say(
    `tooltip, ${how}, h-${n}: ${tip ? `opens after ${ms} ms, ${tip === label ? "the full date" : `WRONG TEXT "${tip}"`}, ${place}` : "DOES NOT OPEN"}, ${left ? "STAYS" : "goes"} on leaving; boxes ${same ? "the same" : `CHANGE: ${before} | ${armed} | ${after}`}`,
  );
  note(!tip || tip === label, `tooltip text (${how})`);
  note(!left, `tooltip stays (${how})`);
  note(same, `boxes (${how})`);
  return `tooltip, ${how}: ${tip ? "opens" : "does not open"}`;
};
const THINGS = {
  avatar: (n) => `${rowAt(n)} button[aria-label*="profile" i]`,
  name: (n) => `${rowAt(n)} button.font-display-tuned`,
  quote: quoteAt,
  link: linkAt,
  image: (n) => `${rowAt(n)} button[aria-label="Open sketch.png"]`,
  reaction: (n) => `${rowAt(n)} button[aria-label*=" reaction, "]`,
  "edited mark": (n) => `${rowAt(n)} span[title^="Edited"]`,
};
// One first hover over a thing in the row, then straight to the row above.
const leaveThing = async (page, n, what, sel, gap, note, say) => {
  await bringTo(page, n);
  const above = await boxOf(page, rowAt(n - 1));
  const to = { x: above.x + above.width / 3, y: above.y + above.height / 2 };
  if (what.startsWith("bar button")) {
    const r = await boxOf(page, rowAt(n));
    await page.mouse.move(r.x + 34, r.y + r.height - 8);
    if (!(await barShown(page, n))) throw new Error(`no bar on h-${n}`);
  }
  const b = await boxOf(page, sel);
  if (!b) throw new Error(`no ${what} in h-${n}`);
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await page.mouse.move(at.x, at.y);
  if (gap) await wait(gap);
  const hit = await page
    .locator(sel)
    .first()
    .evaluate((x, p) => {
      const el = document.elementFromPoint(p.x, p.y);
      return x === el || x.contains(el);
    }, at);
  await page.mouse.move(to.x, to.y);
  const shown = await barShown(page, n - 1);
  await wait(400);
  const kept = await page.locator(barAt(n)).count();
  if (!shown || kept || !hit)
    say(
      `${what}, ${gap} ms, h-${n}: bar above ${shown ? "shown" : "MISSING"}, old bar ${kept ? "STAYS" : "gone"}${hit ? "" : ", the pointer was NOT ON IT"}`,
    );
  note(shown && !kept, `${what} ${gap} ms`);
  note(hit, `${what} ${gap} ms: not on it`);
  return `${what} ${gap} ms: ${shown ? "shown" : "MISSING"}${kept ? " and the old bar STAYS" : ""}`;
};
const barTime = async (browser, sweep) => {
  const wrong = [];
  const all = [];
  for (const [w, h] of [
    [900, 700],
    [390, 844],
  ]) {
    const say = (line) =>
      console.log(`  bartime ${engineName} ${w}x${h}: ${line}`);
    const note = (good, what) => {
      if (!good) wrong.push(`${w}x${h} ${what}`);
    };
    for (const gap of sweep ? [] : [0, 8, 16, 32, 64, 120]) {
      const found = await barWay(browser, w, h, gap, say);
      for (const x of found) note(!/MISSING|STAYS/.test(x), x);
      all.push(...found);
    }
    for (let round = 0; round < (sweep ? 0 : 3); round++) {
      const { page, context, errors } = await hoverPage(browser, w, h, {
        touch: false,
      });
      try {
        for (const [i, how] of [
          "one move onto it",
          "a path that ends on it",
          "small moves on it",
        ].entries())
          all.push(
            await firstTip(
              page,
              [138, 135, 132][(i + round) % 3],
              how,
              note,
              say,
            ),
          );
        for (const e of errors) say(`page error ${e}`);
      } finally {
        await context.close();
      }
    }
    for (let round = 0; round < (sweep ? 3 : 0); round++) {
      const swept = await hoverPage(browser, w, h, { touch: false });
      try {
        for (const [i, gap] of [0, 8].entries()) {
          const n = FULL_ROWS[(i + round) % 2];
          for (const [what, sel] of Object.entries(THINGS))
            all.push(
              await leaveThing(swept.page, n, what, sel(n), gap, note, say),
            );
          await bringTo(swept.page, n);
          const r = await boxOf(swept.page, rowAt(n));
          await swept.page.mouse.move(r.x + 34, r.y + r.height - 8);
          await barShown(swept.page, n);
          const names = await swept.page.evaluate(
            (s) =>
              // Without the set for Shift, which has no box.
              [...document.querySelectorAll(`${s} button`)]
                .filter((b) => b.getBoundingClientRect().width > 0)
                .map(
                  (b) => b.getAttribute("aria-label") ?? b.textContent.trim(),
                ),
            barAt(n),
          );
          if (names.length < 3)
            throw new Error(`bar with ${names.length} buttons`);
          for (const [k, name] of names.entries())
            all.push(
              await leaveThing(
                swept.page,
                n,
                `bar button ${name}`,
                `${barAt(n)} button:visible >> nth=${k}`,
                gap,
                note,
                say,
              ),
            );
        }
        for (const e of swept.errors) say(`page error ${e}`);
      } finally {
        await swept.context.close();
      }
    }
  }
  const sum = {};
  for (const x of all) sum[x] = (sum[x] ?? 0) + 1;
  return {
    bad: wrong.length > 0,
    text: `${wrong.length} wrong; ${Object.entries(sum)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}`,
  };
};
// A row's bar over its own time once that was hovered, and such a time under the day label: what lies on top.
const armedPicture = async (page, name) => {
  if (engineName !== "chromium" || !process.env.SHOTS) return;
  await says(page, name);
  await page.screenshot({
    path: `${process.env.SHOTS}/time-${process.env.BUILD === "released" ? "before" : "after"}-${name}.png`,
  });
};
const armTime = async (page, n) => {
  const b = await boxOf(page, `${rowAt(n)} time[aria-label]`);
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await page.mouse.move(at.x, at.y);
  for (let i = 0; i < 20; i++) {
    await wait(50);
    await page.mouse.move(at.x + (i % 3), at.y);
  }
  await wait(400);
  const tip = await page.locator(DATE_TIP).count();
  // A bar over the time's middle has the pointer. Then once more over the part it leaves free.
  const free = await page.evaluate(
    ([bar, time, { x, y }]) => {
      const shown = document.querySelector(bar);
      if (!shown?.contains(document.elementFromPoint(x, y))) return null;
      const t = document.querySelector(time).getBoundingClientRect();
      const b = shown.getBoundingClientRect();
      return b.left - t.left > 4
        ? { x: (t.left + b.left) / 2, y, wide: b.left - t.left }
        : { wide: 0 };
    },
    [barAt(n), `${rowAt(n)} time[aria-label]`, at],
  );
  if (!free) return { tip, text: tip ? "opened" : "DID NOT OPEN" };
  const middle = `the bar lies over the time's middle, tooltip there ${tip ? "opened" : "none"}`;
  if (!free.wide) return { tip: null, text: `${middle}, no part left free` };
  await page.mouse.move(free.x, free.y, { steps: 4 });
  for (let i = 0; i < 20; i++) {
    await wait(50);
    await page.mouse.move(free.x + (i % 2), free.y);
  }
  await wait(400);
  const left = await page.locator(DATE_TIP).count();
  return {
    tip: left,
    text: `${middle}, over the ${Math.round(free.wide)} px left free ${left ? "opened" : "DID NOT OPEN"}`,
  };
};
const barOverTime = async (at, n, tag, note, say) => {
  const { page, sent } = at;
  await bringTo(page, n);
  const { tip, text } = await armTime(page, n);
  if (n === 138) await armedPicture(page, `tooltip-${tag}`);
  const r = await boxOf(page, rowAt(n));
  await page.mouse.move(r.x + 34, r.y + r.height + 40);
  await wait(500);
  await page.mouse.move(r.x + 34, r.y + r.height - 8, { steps: 4 });
  if (!(await barShown(page, n))) {
    say(`h-${n}: NO BAR`);
    return note(false, `h-${n}: no bar`);
  }
  if (n === 138) await armedPicture(page, `bar-${tag}`);
  const seen = await page.evaluate(
    ([bar, time]) => {
      const t = document.querySelector(time).getBoundingClientRect();
      // The bar holds a second set for Shift, which has no box without it.
      const shown = [...document.querySelectorAll(`${bar} button`)].filter(
        (b) => b.getBoundingClientRect().width > 0,
      );
      return shown.map((b) => {
        const r = b.getBoundingClientRect();
        const over =
          Math.min(r.bottom, t.bottom) - Math.max(r.top, t.top) > 0
            ? Math.max(0, Math.min(r.right, t.right) - Math.max(r.left, t.left))
            : 0;
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const hit = (px, py) => b.contains(document.elementFromPoint(px, py));
        return {
          name: b.getAttribute("aria-label") ?? b.textContent.trim(),
          over: Math.round(over),
          ok:
            hit(x, y) &&
            (!over ||
              hit(
                (Math.max(r.left, t.left) + Math.min(r.right, t.right)) / 2,
                (Math.max(r.top, t.top) + Math.min(r.bottom, t.bottom)) / 2,
              )),
        };
      });
    },
    [barAt(n), `${rowAt(n)} time[aria-label]`],
  );
  say(
    `h-${n}: tooltip ${text}; ${seen.map((b) => `"${b.name}" ${b.ok ? "on top" : "NOT ON TOP"}${b.over ? `, over ${b.over} px of the time` : ""}`).join("; ")}`,
  );
  note(tip !== 0, `h-${n}: tooltip`);
  note(
    seen.length > 2 && seen.every((b) => b.ok),
    `h-${n}: a button is covered`,
  );
  const over = seen.findIndex((b) => b.over > 4);
  if (over < 0) return false;
  // Pressed where it lies over the time. What it sends is answered here and goes nowhere.
  const point = await page.evaluate(
    ([bar, time, i]) => {
      const t = document.querySelector(time).getBoundingClientRect();
      const buttons = [...document.querySelectorAll(`${bar} button`)].filter(
        (b) => b.getBoundingClientRect().width > 0,
      );
      const r = buttons[i].getBoundingClientRect();
      return {
        x: (Math.max(r.left, t.left) + Math.min(r.right, t.right)) / 2,
        y: (Math.max(r.top, t.top) + Math.min(r.bottom, t.bottom)) / 2,
      };
    },
    [barAt(n), `${rowAt(n)} time[aria-label]`, over],
  );
  const state = () =>
    page.evaluate(
      () => document.querySelectorAll('[role="menu"], [role="dialog"]').length,
    );
  sent.length = 0;
  const before = [await reactionsOf(page, n), await state()];
  await page.mouse.move(point.x, point.y, { steps: 6 });
  await wait(200);
  await page.mouse.down();
  await page.mouse.up();
  await wait(700);
  const after = [await reactionsOf(page, n), await state()];
  const works =
    sent.length === 1 || after[1] > before[1] || before[0] !== after[0];
  say(
    `h-${n}: a press on "${seen[over].name}" over the time: ${works ? "works" : "DOES NOTHING"} (${sent.length ? sent.join(", ") : "no reaction request"}; reactions ${before[0]} -> ${after[0]}; menus ${before[1]} -> ${after[1]})`,
  );
  note(works, `h-${n}: press`);
  await page.keyboard.press("Escape");
  await wait(400);
  return true;
};
const underLabel = async (page, n, note, say) => {
  const label = '[data-message-scroller] ~ [data-visible="true"]';
  const time = `${rowAt(n)} time[aria-label]`;
  // The time's middle to the label's.
  const under = async () => {
    await page.mouse.move(2, 2);
    for (let i = 0; i < 3; i++) {
      await list(
        page,
        (l, [t, d]) => {
          const day = document.querySelector(d)?.getBoundingClientRect();
          const r = document.querySelector(t).getBoundingClientRect();
          l.scrollTop +=
            r.top +
            r.height / 2 -
            (day
              ? day.top + day.height / 2
              : l.getBoundingClientRect().top + 14);
        },
        [time, label],
      );
      await wait(900);
    }
    const b = await boxOf(page, label);
    const t = await boxOf(page, time);
    const lies = t.y >= b.y - 1 && t.y + t.height <= b.y + b.height + 1;
    const shot = await page.screenshot({
      clip: { x: b.x, y: b.y, width: b.width, height: b.height },
    });
    const top = await list(page, (l) => l.scrollTop);
    const on = await page.evaluate(
      ([x, y]) => {
        const el = document.elementFromPoint(x, y);
        return el?.closest("time") ? "the time" : "not the time";
      },
      [t.x + t.width / 2, t.y + t.height / 2],
    );
    return { lies, shot, top, on, place: `${t.y - b.y}` };
  };
  await bringTo(page, n);
  const plain = await under();
  await bringTo(page, n);
  await armTime(page, n);
  const armed = await under();
  const same = plain.shot.equals(armed.shot);
  say(
    `h-${n} under the day label: ${plain.lies && armed.lies ? "lies under it" : "NOT UNDER IT"}, ${plain.place} and ${armed.place} px below its top; the label's picture before and after the first hover is ${same ? "the same" : "NOT THE SAME"}; the pointer would be on ${plain.on}, then ${armed.on}`,
  );
  note(plain.lies && armed.lies, `h-${n}: not under the label`);
  note(same && plain.on === armed.on, `h-${n}: label`);
};
cases.BARARMED = async (browser) => {
  const wrong = [];
  let over = 0;
  for (const [w, h] of [
    [390, 844],
    [900, 700],
  ]) {
    const say = (line) =>
      console.log(`  bartime ${engineName} ${w}x${h}: ${line}`);
    const note = (good, what) => {
      if (!good) wrong.push(`${w}x${h} ${what}`);
    };
    const at = await hoverPage(browser, w, h, { touch: false });
    try {
      for (const n of [138, 135, 132])
        if (await barOverTime(at, n, w, note, say)) over++;
      for (const n of [129, 126]) await underLabel(at.page, n, note, say);
      for (const e of at.errors) say(`page error ${e}`);
    } finally {
      await at.context.close();
    }
  }
  if (!over) wrong.push("NOT SET UP: no bar lies over a time");
  return {
    bad: wrong.length > 0,
    text: wrong.length
      ? `${wrong.length} wrong: ${wrong.join("; ")}`
      : `every check as expected, ${over} bars over a time`,
  };
};
cases.BARTIME = (browser) => barTime(browser, false);
cases.BARSWEEP = (browser) => barTime(browser, true);
const PAR = Number(process.env.PAR || 1);
let engineName = "";
for (const engine of ENGINES) {
  engineName = engine;
  const browser = await (engine === "firefox" ? firefox : chromium).launch({
    headless: true,
    ...(engine === "firefox"
      ? {
          firefoxUserPrefs: {
            "media.volume_scale": "0.0",
            "ui.useOverlayScrollbars": 0,
            "widget.windows.overlay-scrollbars.enabled": false,
          },
        }
      : {}),
    ...(process.env.BARS && engine !== "firefox"
      ? { ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--mute-audio"] }
      : {}),
  });
  for (const name of WHICH) {
    const results = [];
    // DONE_FILE: a case already counted is not run again in a later turn.
    const DONE = process.env.DONE_FILE;
    const key = [
      name,
      engine,
      SIZE.join("x"),
      process.env.READER,
      GAPS.join("."),
      process.env.COUNT,
      process.env.RO,
      process.env.CPU,
      process.env.BUSY,
      process.env.WHERE,
      RUNS,
      ...(process.env.DSF ? [`dsf${process.env.DSF}`] : []),
    ].join("|");
    if (
      DONE &&
      fs.existsSync(DONE) &&
      fs.readFileSync(DONE, "utf8").split("\n").includes(key)
    )
      continue;
    const from = samples().length;
    // ESCALATE: with one wrong run, the case is run that often.
    let runs = RUNS;
    while (results.length < runs) {
      const i = results.length;
      results.push(
        ...(await Promise.all(
          Array.from({ length: Math.min(PAR, runs - i) }, (_, k) =>
            cases[name](browser, SIZE[0], SIZE[1], i + k).catch((e) => ({
              bad: true,
              text: `error ${failed(e)}`,
            })),
          ),
        )),
      );
      for (const r of results.slice(i))
        console.log(
          `  done ${r.text?.startsWith("error ") ? "ERR" : r.bad ? "BAD" : "ok"} ${engine} ${name} ${process.env.BUILD}: ${r.text}`,
        );
      for (const c of browser.contexts()) await c.close().catch(() => {});
      if (
        results.length >= runs &&
        runs < Number(process.env.ESCALATE || 0) &&
        results.some((r) => r.bad && !r.text?.includes("[CRASH"))
      ) {
        runs = Number(process.env.ESCALATE);
        console.log(
          `  ESCALATED ${engine} ${name} ${SIZE.join("x")}: a wrong run, now ${runs}`,
        );
      }
    }
    const faults = process.env.STOP_ON_BAD
      ? results.filter((r) => r.bad && !r.text?.includes("[CRASH"))
      : [];
    const over =
      name === "S" ? results.filter((r) => Math.abs(Number(r.seen)) > 0.5) : [];
    if (over.length)
      console.log(
        `  FRAME over 0.5 px ${key}: ${over.length} of ${results.length} runs, worst ${Math.max(...over.map((r) => Math.abs(Number(r.seen)))).toFixed(2)} | ${(over[0].frames || []).slice(0, 4).join(" / ")}`,
      );
    const errors = results.filter((r) => r.text?.startsWith("error "));
    for (const r of errors)
      console.log(
        `  ERROR ${process.env.BUILD || "branch"} ${engine} ${name} ${SIZE.join("x")}: ${r.text}`,
      );
    if (DONE) {
      const seen = [...samples().slice(from), machine()];
      const low = Math.min(...seen.map((s) => s[0])),
        game = seen.some((s) => s[1]),
        crashed = errors.some((r) => r.text.includes("[CRASH"));
      if (faults.length)
        console.log(`  NOT COUNTED ${key}: ${faults.length} bad`);
      else if (!crashed && !game && low >= 8)
        fs.appendFileSync(DONE, `${key}\n`);
      else
        console.log(
          `  NOT COUNTED ${key}: lowest commit free ${low} GiB, game ${game}, crashed ${crashed}`,
        );
    }
    const bad = results.filter((r) => r.bad);
    if (process.env.DSF)
      console.log(
        `  devicePixelRatio read back: ${[...new Set(results.map((r) => r.dpr))].join(",")} (asked ${process.env.DSF})`,
      );
    const scrolls = results
      .map((r) => r.scrolled)
      .filter((x) => x !== undefined);
    if (scrolls.length)
      console.log(
        `  reader scrolled ${Math.round(Math.min(...scrolls))}..${Math.round(Math.max(...scrolls))} px`,
      );
    console.log(
      `${engine} case ${name}: ${bad.length} of ${results.length} bad${
        bad.length
          ? " | " +
            bad
              .slice(0, 8)
              .map((r) => r.text)
              .join("; ")
          : ""
      } [RO ${process.env.RO || 0} CPU ${process.env.CPU || 1} BUSY ${process.env.BUSY || 0} ${process.env.READER || ""} ${SIZE.join("x")}${process.env.DSF ? ` scale ${process.env.DSF}` : ""} n${COUNT} gaps ${GAPS.join(",")}]${results[0]?.seen !== undefined ? ` drift ${Math.max(...results.map((r) => r.off ?? 0)).toFixed(2)}, worst painted frame ${[...new Set(results.map((r) => r.seen))].slice(0, 6).join(" / ")}` : ""}`,
    );
    if (process.env.FRAMES) {
      const r = results.find((r) => r.frames?.length);
      if (r) console.log(r.frames.slice(0, 20).join("\n"));
    }
    const t = results.map((r) => r.t).filter(Boolean);
    if (t.length) {
      const wrong = t.filter((r) => r.wrong),
        painted = t.filter((r) => r.off > 0),
        most = (k) => Math.round(Math.max(0, ...t.map((r) => r[k])));
      const px = (v) => (v === null ? "gone" : Math.round(v));
      console.log(
        `  SUMMARY ${process.env.BUILD || "fix"} ${engine} ${SIZE.join("x")} ${process.env.READER || "wheel"} gap ${GAPS.join(",")}: wrong end ${wrong.length}/${t.length}${
          wrong.length
            ? ` [end/4s later px: ${wrong
                .slice(0, 12)
                .map((r) => `${px(r.end)}/${px(r.later)}`)
                .join(" ")}]`
            : ""
        }; other top message at end ${t.filter((r) => !r.row).length}/${t.length}; runs with frames off ${painted.length}/${t.length}${painted.length ? `, up to ${most("worst")} px, up to ${most("off")} frames, row missing up to ${most("gone")} frames, blank up to ${most("blank")} px` : ""} (control frames off up to ${most("coff")})`,
      );
    }
    if (process.env.LIST)
      for (const r of results)
        console.log(
          `  run ${name} ${engine} ${process.env.BUILD || "branch"}: ${r.text}`,
        );
    if (process.env.ALLLOG)
      for (const r of results)
        console.log(
          `##### ${r.bad ? "BAD" : "ok"} ${r.text}\n` +
            (r.log || []).join("\n"),
        );
    const logged = process.env.TRACE_ROWS ? results[0] : bad[0];
    if (process.env.DEBUG && logged?.log)
      console.log(
        logged.log.slice(-Number(process.env.LINES || 60)).join("\n"),
      );
    if (faults.length) {
      console.log(
        `  STOP ${engine} ${name} ${SIZE.join("x")}: ${faults.length} of ${results.length} bad: ${faults
          .slice(0, 3)
          .map((r) => r.text)
          .join("; ")}`,
      );
      await browser.close();
      process.exit(3);
    }
  }
  await browser.close();
}
