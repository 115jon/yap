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
  return m;
};

async function open(
  browser,
  port,
  w,
  h,
  { total = 150, delay = 0, holdImages = false, serveAfter = false } = {},
) {
  const context = await browser.newContext({
    viewport: { width: w, height: h },
    hasTouch: w < 768,
    isMobile: false,
    ...(process.env.DSF && { deviceScaleFactor: Number(process.env.DSF) }),
  });
  const page = await context.newPage();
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
      await route.fulfill({ response, body: marked });
    },
  );
  const range = (a, b) =>
    Array.from({ length: b - a }, (_, i) => message(a + i, total));
  const net = {
    newer: 0,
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
  await page.locator(`#message-h-${total - 1}`).waitFor({ timeout: 40_000 });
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
const record = (page) =>
  page.evaluate(() => {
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
        .slice(1, 9)
        .map((x) => {
          const m = x.match(
            /^(?:at )?([^\s(@]*)[\s(@]*.*\/([^\/?:]+)[^\/]*?:(\d+):\d+\)?$/,
          );
          return m ? `${m[1] || "?"}:${m[2]}:${m[3]}` : null;
        })
        .filter((x) => x && !/record|who/.test(x))
        .slice(0, 4)
        .join(" < ");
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
  });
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
