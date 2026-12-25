// A long, paged conversation. Run here for `points` with ONLY=returns.
import fs from "node:fs";
import { dirname } from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { failed } from "./machine.mjs";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const png = fs.readFileSync(new URL("./pic.png", import.meta.url));

const users = [
  { id: "u-ada", username: "ada", display_name: "Ada Lovelace" },
  { id: "u-grace", username: "grace", display_name: "Grace Hopper" },
  { id: "u-linus", username: "linus", display_name: "Linus" },
];
const START = Date.parse("2026-10-21T10:00:00Z");

/** A plain grey picture of the given size. */
const grey = (width, height) => {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  // Each line: its filter byte, none, then one grey byte per pixel.
  const lines = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y++) lines[y * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", zlib.deflateSync(lines)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};
/** Small, so that a list which does not hold the saved row still has it on the page. */
const latePicture = grey(240, 100);
/** The visit whose rows h-024 and h-026 carry a picture of no known size, or null. */
let lateVisit = null;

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
  if (i % 29 === 11)
    m.embeds = [
      {
        id: `e${i}`,
        url: `https://example.com/page-${i}`,
        type: "link",
        title: "A page about several things",
        description:
          "Words of description that wrap onto a second line in the card, more or less, on a narrow window.",
        thumbnail: i % 2 ? { url: `/scroll-img/nodim-e${i}.png` } : undefined,
        fields: [],
      },
    ];
  if (lateVisit !== null && (i === 24 || i === 26))
    m.attachments = [
      {
        id: `l${i}`,
        filename: "late.png",
        content_type: "image/png",
        size_bytes: 500,
        // A new address each visit, so that none comes from the cache.
        url: `/scroll-img/late-${i}-${lateVisit}.png`,
        file_key: `x/late-${i}-${lateVisit}.png`,
      },
    ];
  return m;
};

/** The names a clip must not show, once they were replaced. */
let renamed = null;

async function open(
  browser,
  port,
  w,
  h,
  {
    total = 150,
    initial = 50,
    delay = 0,
    holdImages = false,
    serveAfter = false,
    watch = false,
    video = "",
  } = {},
) {
  const context = await browser.newContext({
    ...(video && {
      recordVideo: {
        dir: dirname(video),
        size: { width: w, height: h },
      },
    }),
    viewport: { width: w, height: h },
    hasTouch: w < 768,
    isMobile: false,
    ...(process.env.DSF && { deviceScaleFactor: Number(process.env.DSF) }),
  });
  // The fixture's signed-in user goes by another name in a clip, and the clip
  // shows the local page and nothing from anywhere else.
  if (video) {
    await context.route(/^/, (route) =>
      /^(http|ws):\/\/127\.0\.0\.1:|^(data|blob):/.test(route.request().url())
        ? route.fallback()
        : route.abort(),
    );
    await context.route(/\/dev\/UiFixtures\.tsx/, async (route) => {
      const response = await route.fetch();
      let body = await response.text();
      const own =
        /id: "u-me",\s*username: "(\w+)",\s*display_name: "(\w+)"/.exec(body);
      if (!own) return route.abort();
      renamed = own.slice(1);
      for (const name of renamed)
        body = body.replaceAll(
          new RegExp(`\\b${name}\\b`, "g"),
          /^[A-Z]/.test(name) ? "Robin" : "robin",
        );
      await route.fulfill({ response, body });
    });
  }
  const page = await context.newPage();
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
      if (net.gate) await net.gate;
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
          messages: range(total - initial, total),
          hasMoreBefore: initial < total,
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
  if (process.env.COUNTS) await page.addInitScript(PROBE);
  if (process.env.POINTS) await page.addInitScript(BLOCK);
  if (watch) await page.addInitScript(WATCH);
  await page.addInitScript(() => {
    const Real = window.ResizeObserver;
    window.__ro = new Set();
    window.ResizeObserver = class extends Real {
      constructor(cb) {
        super((entries, o) => {
          if (window.__count)
            for (const e of entries)
              if (
                !e.target.matches?.("[data-message-scroller]") &&
                e.target.closest?.("[data-message-scroller]")
              )
                window.__ro.add(e.target);
          cb(entries, o);
        });
      }
    };
  });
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

// usage: node long.mjs <cost|scroll|fast> <runs> [chromium,firefox] ; env SIZE, BUILD, CPU, BUSY, KINDS
const { firefox } = createRequire(import.meta.url)("playwright-core");
const PORT = Number(process.env.PORT || 5241);
const MODE = process.argv[2] || "cost";
const RUNS = Number(process.argv[3] || 5);
const ENGINES = (process.argv[4] || "chromium,firefox").split(",");
const SIZE = (process.env.SIZE || "900x700").split("x").map(Number);
const TOTAL = Number(process.env.TOTAL || 600);
const hid = (n) => `h-${String(n).padStart(3, "0")}`;
const list = (page, fn, arg) =>
  page.locator("[data-message-scroller]").first().evaluate(fn, arg);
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
        useChatStore.getState().dispatch({ type: "DELETE_MESSAGE", id });
        if (gap > 0) await new Promise((r) => setTimeout(r, gap));
        else if (gap === 0) await task();
      }
    },
    [ids, gap],
  );
// Visit every row from the end up, so each is measured, then rest in the middle.
const measureAll = async (page) => {
  await list(page, async (l) => {
    const frame = () =>
      new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const step = async (to) => {
      l.scrollTop = to;
      await frame();
      await frame();
    };
    for (let k = 0; k < 2000 && l.scrollTop > 0; k++)
      await step(Math.max(0, l.scrollTop - l.clientHeight));
    for (let k = 0; k < 2000 && l.scrollTop < l.scrollHeight * 0.55; k++)
      await step(l.scrollTop + l.clientHeight);
  });
  await wait(1500);
};
const look = (page) =>
  list(page, (l) => {
    const top = l.getBoundingClientRect().top;
    const rows = [...l.querySelectorAll('[id^="message-"]')]
      .map((el) => {
        const b = el.getBoundingClientRect();
        return { id: el.id.slice(8), y: b.top - top, end: b.bottom - top };
      })
      .sort((a, b) => a.y - b.y);
    const first = rows.find((r) => r.end > 1);
    const a = rows.find((r) => r.y >= 40);
    return {
      first: first && { id: first.id, y: Math.round(first.y) },
      a: a && { id: a.id, y: a.y },
      st: Math.round(l.scrollTop),
      sh: l.scrollHeight,
      ch: l.clientHeight,
    };
  });
// One record per painted frame.
const frames = async (page) => {
  await page.evaluate(() => {
    const w = (window.__w = { all: [], on: true });
    const l = document.querySelector("[data-message-scroller]");
    const dummy = document.body.appendChild(document.createElement("div"));
    dummy.style.cssText = "position:fixed;left:-9px;top:0;height:1px;width:1px";
    let n = 0;
    new ResizeObserver(() => {
      if (!w.on) return;
      const t = l.getBoundingClientRect().top,
        h = l.clientHeight,
        rows = {};
      for (const r of l.querySelectorAll('[id^="message-"]')) {
        const b = r.getBoundingClientRect();
        if (b.bottom > t && b.top < t + h) rows[r.id] = b.top - t;
      }
      w.all.push({ rows, st: l.scrollTop, sh: l.scrollHeight, ch: h });
    }).observe(dummy);
    const tick = () => {
      dummy.style.width = `${1 + (n++ % 2)}px`;
      if (w.on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // Reading upward, rows only move down; the thumb only goes up.
  return () =>
    page.evaluate(() => {
      const w = window.__w;
      w.on = false;
      let moved = 0,
        back = 0,
        worstBack = 0,
        step = 0,
        lost = 0,
        thumbBack = 0,
        worstThumb = 0,
        shStep = 0,
        prev = null;
      for (const f of w.all) {
        if (prev) {
          const d = Object.keys(f.rows)
            .filter((id) => id in prev.rows)
            .map((id) => f.rows[id] - prev.rows[id])
            .sort((a, b) => a - b);
          if (!d.length) lost++;
          else {
            const m = d[Math.floor(d.length / 2)];
            moved += m;
            if (m < -1) {
              back++;
              worstBack = Math.min(worstBack, m);
            }
            step = Math.max(step, m);
          }
          const thumb = (x) => x.st / Math.max(1, x.sh - x.ch);
          const t = (thumb(f) - thumb(prev)) * 100;
          if (t > 0.05) {
            thumbBack++;
            worstThumb = Math.max(worstThumb, t);
          }
          shStep = Math.max(shStep, Math.abs(f.sh - prev.sh));
        }
        prev = f;
      }
      return {
        frames: w.all.length,
        moved: Math.round(moved),
        back,
        worstBack: Math.round(worstBack),
        step: Math.round(step),
        lost,
        thumbBack,
        worstThumb: +worstThumb.toFixed(2),
        shStep,
      };
    });
};
// rAF intervals while something runs.
const timing = async (page) => {
  await page.evaluate(() => {
    const w = (window.__t = { all: [], ends: [], on: true });
    let last = performance.now();
    const tick = (now) => {
      w.all.push(now - last);
      w.ends.push(now);
      last = now;
      if (w.on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return () =>
    page.evaluate(() => {
      window.__t.on = false;
      const a = window.__t.all.slice(1).sort((x, y) => x - y);
      return {
        longest: Math.round(a.at(-1)),
        p95: Math.round(a[Math.floor(a.length * 0.95)]),
        over: a.filter((x) => x > 25).length,
        stalls: a.filter((x) => x > 500).map((x) => Math.round(x)),
        n: a.length,
      };
    });
};
// Which messages go, relative to the first whole row in view (n).
const KINDS = {
  none: () => [],
  near: (n) => [hid(n - 3)],
  far: (n) => [hid(n - 150)],
  burst0: (n) => Array.from({ length: 20 }, (_, k) => hid(n - 100 - k)),
  burst100: (n) => Array.from({ length: 20 }, (_, k) => hid(n - 100 - k)),
};
const WHICH = (
  process.env.KINDS ||
  (MODE === "scroll" ? "none,near,burst0" : "near,burst0,burst100")
).split(",");
// COUNTS=1: when the list is written to, and the main thread's long tasks, on one clock.
const PROBE = () => {
  const w = (window.__c = { hits: [], long: [], on: false });
  window.__hit = (k) => {
    if (w.on) w.hits.push([performance.now(), k]);
  };
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries())
        if (w.on && e.duration > 500) w.long.push([e.startTime, e.duration]);
    }).observe({ entryTypes: ["longtask"] });
  } catch {}
  const mine = (el) => el.matches?.("[data-message-scroller]");
  const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
  Object.defineProperty(Element.prototype, "scrollTop", {
    ...top,
    set(v) {
      if (mine(this)) window.__hit("writes");
      top.set.call(this, v);
    },
  });
  for (const name of ["scrollTo", "scrollBy"]) {
    const real = Element.prototype[name];
    Element.prototype[name] = function (...a) {
      if (mine(this)) window.__hit("writes");
      return real.apply(this, a);
    };
  }
  window.addEventListener(
    "scroll",
    (e) => {
      if (!e.isTrusted && e.target.matches?.("[data-message-scroller]"))
        window.__hit("told");
    },
    true,
  );
  const Real = window.MutationObserver;
  window.MutationObserver = class extends Real {
    constructor(cb) {
      super((records, o) => {
        if (records.some((r) => r.target.closest?.("[data-message-scroller]")))
          window.__hit("observed");
        cb(records, o);
      });
    }
  };
};
const countsOf = () => {
  const w = window.__c,
    t = window.__t;
  if (!w) return null;
  const keys = ["holds", "writes", "told", "observed", "seek"];
  const within = (a, b) =>
    Object.fromEntries(
      keys.map((k) => [
        k,
        w.hits.filter((h) => h[1] === k && h[0] >= a && h[0] <= b).length,
      ]),
    );
  const frames = t.ends.map((end, i) => ({ ms: t.all[i], end })).slice(1);
  const most = Object.fromEntries(
    keys.map((k) => [
      k,
      Math.max(0, ...frames.map((f) => within(f.end - f.ms, f.end)[k])),
    ]),
  );
  return {
    most,
    total: within(0, Infinity),
    stalledFrames: frames
      .filter((f) => f.ms > 500)
      .map((f) => ({ ms: Math.round(f.ms), ...within(f.end - f.ms, f.end) })),
    stalledTasks: w.long.map(([a, d]) => ({
      ms: Math.round(d),
      ...within(a, a + d),
    })),
  };
};
const say = (c) =>
  c &&
  Object.entries(c)
    .map(([k, v]) => `${k} ${v}`)
    .join(" ");
const prepare = async (browser) => {
  const ctx = await open(browser, PORT, SIZE[0], SIZE[1], {
    total: TOTAL,
    initial: TOTAL,
  });
  await measureAll(ctx.page);
  return ctx;
};
const cases = {
  async cost(browser, kind) {
    const { context, page } = await prepare(browser);
    const before = await look(page);
    const n = Number(before.a.id.slice(-3));
    await page.evaluate(() => {
      window.__count = true;
      window.__ro.clear();
    });
    const stop = await timing(page);
    await page.evaluate(() => {
      if (window.__c) window.__c.on = true;
    });
    await removeEach(page, KINDS[kind](n), kind === "burst100" ? 100 : 0);
    await wait(1200);
    const t = await stop();
    const counts = await page.evaluate(countsOf);
    const rows = await page.evaluate(() => window.__ro.size);
    const moved = await page.evaluate(
      ([id, y]) => {
        const el = document.getElementById(`message-${id}`);
        return el
          ? el.getBoundingClientRect().top -
              document
                .querySelector("[data-message-scroller]")
                .getBoundingClientRect().top -
              y
          : null;
      },
      [before.a.id, before.a.y],
    );
    const after = await look(page);
    await context.close();
    return {
      counts,
      rows,
      longest: t.longest,
      stalls: t.stalls,
      over: t.over,
      moved: moved === null ? null : +moved.toFixed(1),
      sh: after.sh - before.sh,
      thumb: +(
        100 *
        (after.st / (after.sh - after.ch) - before.st / (before.sh - before.ch))
      ).toFixed(2),
    };
  },
  async scroll(browser, kind, how) {
    const { context, page } = await prepare(browser);
    const before = await look(page);
    const n = Number(before.a.id.slice(-3));
    await removeEach(page, KINDS[kind](n), kind === "burst100" ? 100 : 0);
    await wait(1500);
    const box = await page
      .locator("[data-message-scroller]")
      .first()
      .boundingBox();
    if (how === "key")
      await page.mouse.click(box.x + 6, box.y + box.height / 2);
    else await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await wait(300);
    const stop = await frames(page);
    if (how === "key")
      for (let k = 0; k < 30; k++) {
        await page.keyboard.press("PageUp");
        await wait(300);
      }
    else
      for (let k = 0; k < 150; k++) {
        await page.mouse.wheel(0, -100);
        await wait(60);
      }
    await wait(1500);
    const seen = await stop();
    const end = await look(page);
    // And on to the very first message.
    await list(page, async (l) => {
      for (let k = 0; k < 3000 && l.scrollTop > 0; k++) {
        l.scrollTop -= l.clientHeight / 2;
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      }
    });
    await wait(1200);
    const top = await look(page);
    await context.close();
    return {
      ...seen,
      landed: end.first && `${end.first.id}@${end.first.y}`,
      top: `${top.st} ${top.first?.id}@${top.first?.y}`,
    };
  },
  async fast(browser) {
    const { context, page } = await open(browser, PORT, SIZE[0], SIZE[1], {
      total: TOTAL,
      initial: TOTAL,
    });
    if (process.env.CPU && browser.browserType().name() === "chromium")
      await (
        await context.newCDPSession(page)
      ).send("Emulation.setCPUThrottlingRate", {
        rate: Number(process.env.CPU),
      });
    await page.evaluate(() => (window.__slow = true));
    const box = await page
      .locator("[data-message-scroller]")
      .first()
      .boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await wait(300);
    const pass = async (dy) => {
      const stop = await timing(page);
      for (let k = 0; k < 120; k++) {
        await page.mouse.wheel(0, dy);
        await wait(16);
      }
      await wait(400);
      return stop();
    };
    const fresh = await pass(-600);
    const again = await pass(600);
    const st = await list(page, (l) => Math.round(l.scrollTop));
    await context.close();
    return { fresh, again, st };
  },
};
// Review cases: what holds still, with and without an earlier delete.
const send = (page, actions) =>
  page.evaluate(async (actions) => {
    const { useChatStore } = await import("/src/stores/chat-store.ts");
    for (const action of actions) useChatStore.getState().dispatch(action);
  }, actions);
const del = (n) => ({ type: "DELETE_MESSAGE", id: hid(n) });
const grow = (n, lines = 6) => ({
  type: "UPDATE_MESSAGE",
  id: hid(n),
  content: Array.from({ length: lines }, (_, k) => `edited line ${k + 1}`).join(
    "\n",
  ),
});
const added = (i) => ({
  type: "APPEND_MESSAGE",
  message: {
    id: hid(i),
    channel_id: "ch-general",
    author_id: "u-ada",
    author: { id: "u-ada", username: "ada", display_name: "Ada Lovelace" },
    content: "A new one",
    is_pinned: false,
    created_at: new Date().toISOString(),
  },
});
const yOfRow = (page, id) =>
  page.evaluate((id) => {
    const el = document.getElementById(`message-${id}`);
    return el
      ? el.getBoundingClientRect().top -
          document
            .querySelector("[data-message-scroller]")
            .getBoundingClientRect().top
      : null;
  }, id);
// The reader's way there and back, in exact steps: wheel distances vary by engine.
const travel = async (page, total) => {
  await list(
    page,
    async (l, total) => {
      for (let left = Math.abs(total); left > 0; left -= 200) {
        l.scrollTop += Math.sign(total) * Math.min(200, left);
        await new Promise((r) => setTimeout(r, 60));
      }
    },
    total,
  );
  await new Promise((r) => setTimeout(r, 900));
};
// Rest with the top row cut off by 20 px; `a` is the first whole row.
const rest = async (browser) => {
  const ctx = await open(browser, PORT, SIZE[0], SIZE[1], {
    total: 220,
    initial: 220,
  });
  await measureAll(ctx.page);
  await list(ctx.page, (l) => {
    const top = l.getBoundingClientRect().top;
    const row = [...l.querySelectorAll('[id^="message-"]')].find((x) => {
      const b = x.getBoundingClientRect();
      return b.top - top > 0 && b.height > 60;
    });
    l.scrollTop += row.getBoundingClientRect().top - top + 20;
  });
  await wait(1200);
  const at = await look(ctx.page);
  return { ...ctx, at, n: Number(at.a.id.slice(-3)) };
};
// How far `id` ends from `want`, and how many painted frames showed it anywhere else than the end.
let traced = false;
const judge = async (page, id, want, act) => {
  const stop = await frames(page);
  await page.evaluate((id) => {
    const w = (window.__y = { ys: [], on: true });
    const l = document.querySelector("[data-message-scroller]");
    const dummy = document.body.appendChild(document.createElement("div"));
    dummy.style.cssText = "position:fixed;left:-9px;top:0;height:1px;width:1px";
    let n = 0;
    w.trace = [];
    new ResizeObserver(() => {
      const el = document.getElementById(`message-${id}`);
      if (w.on)
        w.ys.push(
          el
            ? el.getBoundingClientRect().top - l.getBoundingClientRect().top
            : null,
        );
      if (w.on) {
        const b = l.getBoundingClientRect();
        const rows = [...l.querySelectorAll("[data-row-id]")];
        const vis = rows
          .filter((r) => {
            const q = r.getBoundingClientRect();
            return (
              q.bottom > b.top + 1 &&
              q.top < b.bottom - 1 &&
              getComputedStyle(r.parentElement).visibility !== "hidden"
            );
          })
          .map((r) => [
            r.dataset.rowId,
            Math.round(r.getBoundingClientRect().top - b.top),
          ])
          .sort((x, y) => x[1] - y[1]);
        w.trace.push(
          `st ${Math.round(l.scrollTop)} sh ${l.scrollHeight} rows ${rows.length} [${rows[0]?.dataset.rowId}..${rows.at(-1)?.dataset.rowId}] in view ${vis.length} ${vis[0]?.join("@")} .. ${vis.at(-1)?.join("@")} held ${el ? Math.round(el.getBoundingClientRect().top - b.top) : "-"}`,
        );
      }
    }).observe(dummy);
    const tick = () => {
      dummy.style.width = `${1 + (n++ % 2)}px`;
      if (w.on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, id);
  if (process.env.TRACE)
    await page.evaluate(() => {
      const l = document.querySelector("[data-message-scroller]"),
        log = window.__y.trace,
        t0 = performance.now();
      const who = () =>
        new Error().stack
          .split("\n")
          .slice(3, 8)
          .map((x) => {
            const m = x.match(/at (?:(\S+) \()?.*\/([^/?:]+)[^/]*:(\d+):\d+/);
            return m ? `${m[1] || "?"}:${m[2]}:${m[3]}` : "";
          })
          .filter(Boolean)
          .join(" < ");
      const note = (x) =>
        log.push(
          `W ${Math.round(performance.now() - t0)}ms ${x} -> st ${Math.round(l.scrollTop)} <- ${who()}`,
        );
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
          prop.set.call(this, v);
          note(`scrollTop=${Math.round(v)}`);
        },
      });
      for (const fn of ["scrollTo", "scrollBy"]) {
        const real = l[fn];
        l[fn] = function (...a) {
          real.apply(this, a);
          note(`${fn} ${Math.round(a[0]?.top ?? a[1] ?? 0)}`);
        };
      }
      log.push(`ACT st ${l.scrollTop}`);
    });
  await act();
  await wait(1200);
  await stop();
  const ys = await page.evaluate(() => {
    window.__y.on = false;
    return window.__y.ys;
  });
  if (process.env.TRACE && !traced) {
    traced = true;
    const t = await page.evaluate(() => window.__y.trace);
    let last = "";
    t.forEach((line, n) => {
      if (line !== last) console.log(`TRACE ${n} ${line}`);
      last = line;
    });
  }
  const end = ys.at(-1);
  return {
    moved: end === null ? null : +(end - want).toFixed(1),
    off:
      end === null
        ? -1
        : ys.filter((y) => y === null || Math.abs(y - end) >= 0.5).length,
    worst:
      end === null
        ? -1
        : +Math.max(
            0,
            ...ys.filter((y) => y !== null).map((y) => Math.abs(y - end)),
          ).toFixed(1),
    lost: ys.filter((y) => y === null).length,
  };
};
const EDGE = {
  // Held row scrolled out of the page, a row between changes, scroll back.
  async away(c, deleted) {
    if (deleted) await send(c.page, [del(c.n - 30)]);
    await wait(900);
    await travel(c.page, -4000);
    await send(c.page, [grow(c.n - 10)]);
    await wait(600);
    return judge(c.page, c.at.a.id, c.at.a.y, () => travel(c.page, 4000));
  },
  async editAbove(c, deleted) {
    if (deleted) await send(c.page, [del(c.n - 30)]);
    await wait(900);
    return judge(c.page, c.at.a.id, c.at.a.y, () =>
      send(c.page, [grow(c.n - 6)]),
    );
  },
  async growCutRow(c, deleted) {
    if (deleted) await send(c.page, [del(c.n - 30)]);
    await wait(900);
    return judge(c.page, c.at.a.id, c.at.a.y, () =>
      send(c.page, [grow(Number(c.at.first.id.slice(-3)))]),
    );
  },
  // The top row and two on each side go at once: the next row takes the top's place.
  async acrossEdge(c) {
    const t = Number(c.at.first.id.slice(-3));
    return judge(c.page, hid(t + 3), Math.max(c.at.first.y, 0), () =>
      send(c.page, [t - 2, t - 1, t, t + 1, t + 2].map(del)),
    );
  },
  async topRow(c) {
    const t = Number(c.at.first.id.slice(-3));
    return judge(c.page, hid(t + 1), Math.max(c.at.first.y, 0), () =>
      send(c.page, [del(t)]),
    );
  },
  async belowHeld(c) {
    return judge(c.page, c.at.a.id, c.at.a.y, () =>
      send(c.page, [del(c.n + 1)]),
    );
  },
  async deleteAndAppend(c) {
    return judge(c.page, c.at.a.id, c.at.a.y, () =>
      send(c.page, [del(c.n - 3), added(900)]),
    );
  },
  async deleteTwoAndAppend(c) {
    return judge(c.page, c.at.a.id, c.at.a.y, () =>
      send(c.page, [del(c.n - 3), del(c.n - 12), added(900)]),
    );
  },
};
// The points that need a browser: an older page during a smooth jump, a saved place from another
// channel, a jump whose page is blocked as it starts, and a wheel step right after a seek.
const BLOCK = () => {
  const real = Element.prototype.scrollTo;
  Element.prototype.scrollTo = function (...a) {
    const done = real.apply(this, a);
    if (
      window.__block &&
      a[0]?.behavior === "smooth" &&
      this.matches?.("[data-message-scroller]")
    ) {
      const ms = window.__block;
      window.__block = 0;
      setTimeout(() => {
        const t = performance.now();
        while (performance.now() - t < ms) {
          // busy
        }
        window.__blocked = true;
        // How far the list has moved at each of the next ten frame callbacks: the holder looks in the same ones.
        const from = this.scrollTop,
          seen = [];
        const tick = () => {
          seen.push(Math.round((from - this.scrollTop) * 10) / 10);
          if (seen.length < 10) requestAnimationFrame(tick);
          else window.__after = seen;
        };
        requestAnimationFrame(tick);
      }, 0);
    }
    return done;
  };
};
const offset = async (page, id) => {
  const y = await yOfRow(page, id);
  return y === null ? "gone" : Math.round(y);
};
const endGap = (page) =>
  list(page, (l) => Math.round(l.scrollHeight - l.scrollTop - l.clientHeight));
// Once the glide has gone `past` px, 50 older rows arrive.
const prependOlder = (page, past) =>
  page.evaluate(
    (past) =>
      new Promise((done) => {
        const l = document.querySelector("[data-message-scroller]");
        const from = l.scrollTop;
        let frames = 0;
        const look = async () => {
          if (from - l.scrollTop < past && ++frames < 300)
            return requestAnimationFrame(look);
          const glided = Math.round(from - l.scrollTop);
          const { useChatStore } = await import("/src/stores/chat-store.ts");
          const s = useChatStore.getState();
          const base = s.messages.find(
            (m) =>
              !m.reply_to_id && !m.attachments?.length && !m.embeds?.length,
          );
          s.dispatch({
            type: "PREPEND_MESSAGES",
            channelId: "ch-general",
            hasMoreBefore: false,
            messages: Array.from({ length: 50 }, (_, i) => ({
              ...base,
              id: `o-${i}`,
              content: `older ${i}`,
              created_at: new Date(
                Date.parse(s.messages[0].created_at) - (50 - i) * 60000,
              ).toISOString(),
            })),
          });
          done(glided);
        };
        requestAnimationFrame(look);
      }),
    past,
  );
// From the end to message 5, by the newest message's reply preview.
const jumpToFive = async (page) => {
  await measureAll(page);
  await list(page, (l) => {
    l.scrollTop = l.scrollHeight;
  });
  await wait(1000);
};
const clickReply = (page) =>
  page.locator("#message-h-219").getByText("Message number 5.").click();
// Where the list is every 200 ms, so a run that does not arrive shows its way.
const path = async (page, ms) => {
  const seen = [];
  for (let t = 0; t < ms; t += 200) {
    await wait(200);
    seen.push(await list(page, (l) => Math.round(l.scrollTop)));
  }
  return seen.join(",");
};
const wheelUp = async (page, total) => {
  const box = await page
    .locator("[data-message-scroller]")
    .first()
    .boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let left = total; left > 0; left -= 300) {
    await page.mouse.wheel(0, -Math.min(300, left));
    await wait(250);
  }
  await wait(900);
};
const POINTS = {
  async olderJump(browser, prepend) {
    const { context, page } = await open(browser, PORT, SIZE[0], SIZE[1], {
      total: 220,
      initial: 220,
    });
    await jumpToFive(page);
    const older = prepend ? prependOlder(page, 1000) : null;
    await clickReply(page);
    const glided = older ? await older : null;
    const way = await path(page, 3000);
    const y = await offset(page, hid(5));
    const out = {
      arrived: typeof y === "number" && y >= 0 && y < SIZE[1],
      y,
      glided,
      way,
    };
    await context.close();
    return out;
  },
  // The saved place is older than the newest rows: they are all the list has when it opens.
  async olderSaved(browser) {
    const { context, page } = await open(browser, PORT, SIZE[0], SIZE[1], {
      total: 220,
    });
    const show = (channelId) =>
      send(page, [{ type: "SET_ACTIVE_CHANNEL", channelId }]);
    const id = hid(15);
    await show("ch-random");
    await page
      .locator('[id^="message-r-"]')
      .first()
      .waitFor({ state: "attached", timeout: 8000 });
    await wait(800);
    await send(page, [
      { type: "SET_SCROLL_POSITION", channelId: "ch-general", messageId: id },
    ]);
    let around = 0;
    await page.route(
      /channels\/ch-general\/messages.*[?&]around=/,
      async (r) => {
        around++;
        await wait(600);
        await r.fallback();
      },
    );
    // Every frame with the list: where the saved row is, if it is there, and whether the newest shows.
    await page.evaluate((id) => {
      const w = (window.__s = { ys: [], end: 0, on: true });
      const sample = () => {
        const l = document.querySelector("[data-message-scroller]");
        if (l && l.querySelector('[id^="message-h-"]')) {
          const box = l.getBoundingClientRect();
          const el = document.getElementById(`message-${id}`);
          const last = document.getElementById("message-h-219");
          w.ys.push(el ? el.getBoundingClientRect().top - box.top : null);
          if (last && last.getBoundingClientRect().top < box.bottom) w.end++;
        }
        if (w.on) requestAnimationFrame(() => setTimeout(sample, 0));
      };
      requestAnimationFrame(() => setTimeout(sample, 0));
    }, id);
    await show("ch-general");
    await wait(3000);
    const seen = await page.evaluate(() => {
      window.__s.on = false;
      return window.__s;
    });
    const after = await page.evaluate(
      async () =>
        (await import("/src/stores/chat-store.ts")).useChatStore.getState()
          .scrollPositions["ch-general"] ?? null,
    );
    await context.close();
    const at = seen.ys.at(-1) ?? null;
    // The frames after the row first shows that have it anywhere else.
    const first = seen.ys.findIndex((y) => y !== null);
    const moved =
      at === null || first < 0
        ? 0
        : seen.ys.slice(first).filter((y) => y === null || Math.abs(y - at) > 2)
            .length;
    return {
      asked: around,
      y: at === null ? "gone" : Math.round(at),
      moved,
      end: seen.end,
      frames: seen.ys.length,
      after,
    };
  },
  async savedPlace(browser, late) {
    const { context, page } = await open(browser, PORT, SIZE[0], SIZE[1], {
      total: 220,
      initial: 220,
    });
    await wheelUp(page, 900);
    await wait(600);
    // Where every row is as the reader leaves: the saved one's is what to compare with.
    const left = await list(page, (l) =>
      Object.fromEntries(
        [...l.querySelectorAll('[id^="message-"]')].map((el) => [
          el.id.slice(8),
          Math.round(
            el.getBoundingClientRect().top - l.getBoundingClientRect().top,
          ),
        ]),
      ),
    );
    // The fixture's channel list does not switch; the store does.
    const show = (channelId) =>
      send(page, [{ type: "SET_ACTIVE_CHANNEL", channelId }]);
    await show("ch-random");
    // The released code opens a channel never visited at its top: any of its rows will do.
    await page
      .locator('[id^="message-r-"]')
      .first()
      .waitFor({ state: "attached", timeout: 8000 })
      .catch(async () => {
        throw new Error(
          `no other channel: ${await page.evaluate(async () => {
            const { useChatStore } = await import("/src/stores/chat-store.ts");
            const s = useChatStore.getState();
            return `active ${s.activeChannelId} cached ${s.messagesByChannelId["ch-random"]?.length} rows ${document.querySelectorAll('[id^="message-"]').length}`;
          })}`,
        );
      });
    await wait(800);
    const saved = await page.evaluate(
      async () =>
        (await import("/src/stores/chat-store.ts")).useChatStore.getState()
          .scrollPositions["ch-general"] ?? null,
    );
    if (late) {
      await page.evaluate(async () => {
        const { useChatStore } = await import("/src/stores/chat-store.ts");
        useChatStore.setState((s) => ({
          messagesByChannelId: { ...s.messagesByChannelId, "ch-general": [] },
          messagesLoadedByChannelId: {
            ...s.messagesLoadedByChannelId,
            "ch-general": false,
          },
        }));
      });
      await page.route(/channels\/ch-general\/messages/, async (r) => {
        await wait(600);
        await r.fallback();
      });
    }
    // Every frame with the list: where the saved row is, and whether the end shows.
    await page.evaluate((id) => {
      const w = (window.__s = { ys: [], end: 0, on: true });
      const sample = () => {
        const l = document.querySelector("[data-message-scroller]");
        if (l && l.querySelector('[id^="message-h-"]')) {
          const box = l.getBoundingClientRect();
          const el = document.getElementById(`message-${id}`);
          const last = document.getElementById("message-h-219");
          w.ys.push(el ? el.getBoundingClientRect().top - box.top : null);
          if (last && last.getBoundingClientRect().top < box.bottom) w.end++;
        }
        if (w.on) requestAnimationFrame(() => setTimeout(sample, 0));
      };
      requestAnimationFrame(() => setTimeout(sample, 0));
    }, saved);
    await show("ch-general");
    await wait(3000);
    const seen = await page.evaluate(() => {
      window.__s.on = false;
      return window.__s;
    });
    await context.close();
    const at = seen.ys.at(-1) ?? null;
    return {
      saved,
      was: left[saved] ?? "gone",
      y: at === null ? "gone" : Math.round(at),
      elsewhere: seen.ys.filter(
        (y) => y === null || at === null || Math.abs(y - at) > 2,
      ).length,
      end: seen.end,
      frames: seen.ys.length,
    };
  },
  // Leave and come back five times without touching the list: the stored place
  // and where it shows must be the same every time. Two rows above the saved
  // one grow late on each visit.
  // `<kind>-self` grows the saved row itself instead, on one visit.
  // `endpic` and `endnew` are `end` with those two rows carrying pictures that
  // load late; in `endnew` the newer page has arrived below before they do.
  async returns(browser, what) {
    const [kind, self] = what.split("-");
    const late = kind === "endpic" || kind === "endnew";
    const at = { older: 15, cached: 100, end: 27, endpic: 27, endnew: 27 }[
      kind
    ];
    const id = hid(at);
    lateVisit = null;
    const { context, page, net } = await open(browser, PORT, SIZE[0], SIZE[1], {
      total: 220,
      initial: kind === "cached" ? 220 : 50,
      serveAfter: kind === "endnew",
    });
    // The pictures' requests, until they are let go.
    const held = [];
    await page.route(/scroll-img\/late-/, async (route) => {
      const row = route
        .request()
        .url()
        .match(/late-(\d+)-/)?.[1];
      await new Promise((go) => held.push({ row, go }));
      await route
        .fulfill({ body: latePicture, contentType: "image/png" })
        .catch(() => {});
    });
    const letGo = () => {
      for (const { go } of held.splice(0)) go();
    };
    /** Rows h-024 and h-026 and the saved one, as they are now. */
    const rowsNow = () =>
      page.evaluate(async (id) => {
        const list = document.querySelector("[data-message-scroller]");
        const top = list.getBoundingClientRect().top;
        const box = (x) =>
          document.getElementById(`message-${x}`)?.getBoundingClientRect();
        const { useChatStore } = await import("/src/stores/chat-store.ts");
        const saved = box(id);
        return {
          rows: ["h-024", "h-026"].map((x) => {
            const b = box(x);
            return b && saved
              ? {
                  h: b.height,
                  // Starts in the view and ends above the saved row.
                  inView:
                    b.top - top >= -1 &&
                    b.top - top < list.clientHeight &&
                    b.bottom <= saved.top + 1,
                }
              : null;
          }),
          newer: useChatStore.getState().messages.some((m) => m.id === "h-030"),
          below: Math.round(
            list.scrollHeight - list.scrollTop - list.clientHeight,
          ),
        };
      }, id);
    const show = (channelId) =>
      send(page, [{ type: "SET_ACTIVE_CHANNEL", channelId }]);
    const stored = () =>
      page.evaluate(
        async () =>
          (await import("/src/stores/chat-store.ts")).useChatStore.getState()
            .scrollPositions["ch-general"] ?? null,
      );
    // Without its cache the channel loads the newest again and fetches the saved place.
    const evict = () =>
      kind !== "cached" &&
      page.evaluate(async () => {
        const { useChatStore } = await import("/src/stores/chat-store.ts");
        useChatStore.setState((s) => ({
          messagesByChannelId: { ...s.messagesByChannelId, "ch-general": [] },
          messagesLoadedByChannelId: {
            ...s.messagesLoadedByChannelId,
            "ch-general": false,
          },
        }));
      });
    let around = 0;
    await page.route(
      /channels\/ch-general\/messages.*[?&]around=/,
      async (r) => {
        around++;
        await wait(600);
        await r.fallback();
      },
    );
    await show("ch-random");
    await page
      .locator('[id^="message-r-"]')
      .first()
      .waitFor({ state: "attached", timeout: 8000 })
      .catch(() => {});
    await wait(800);
    await send(page, [
      { type: "SET_SCROLL_POSITION", channelId: "ch-general", messageId: id },
    ]);
    await evict();
    const places = [],
      ys = [],
      tops = [],
      grown = [],
      before = [],
      above = [];
    // For the late pictures, one entry a visit.
    const pics = [],
      grew = [],
      view = [],
      newer = [],
      fetched = [];
    for (let i = 0; i < (self ? 1 : 5); i++) {
      if (late) {
        letGo();
        lateVisit = i + 1;
        net.newer = 0;
      }
      // The newer page waits until the saved row rests at the end of its page.
      let openGate;
      if (kind === "endnew") net.gate = new Promise((r) => (openGate = r));
      const askedBefore = around;
      await show("ch-general");
      await page
        .locator(`#message-${id}`)
        .waitFor({ state: "attached", timeout: 8000 })
        .catch(() => {});
      if (openGate) {
        const place = () =>
          page.evaluate((id) => {
            const el = document.getElementById(`message-${id}`);
            return el ? Math.round(el.getBoundingClientRect().top) : null;
          }, id);
        let last = null;
        for (let n = 0, same = 0; n < 60 && same < 8; n++) {
          await wait(100);
          const y = await place();
          same = y !== null && y === last ? same + 1 : 0;
          last = y;
        }
        openGate();
        await page
          .waitForFunction(
            async () =>
              (await import("/src/stores/chat-store.ts")).useChatStore
                .getState()
                .messages.some((m) => m.id === "h-030"),
            null,
            { timeout: 8000 },
          )
          .catch(() => {});
      }
      await wait(1200);
      const rest = await page.evaluate(
        ([id, over]) => {
          const top = document
            .querySelector("[data-message-scroller]")
            .getBoundingClientRect().top;
          const y = (x, edge) => {
            const el = document.getElementById(`message-${x}`);
            return el
              ? Math.round((el.getBoundingClientRect()[edge] - top) * 100) / 100
              : "gone";
          };
          return [y(id, "top"), y(over, "bottom")];
        },
        [id, hid(at - 1)],
      );
      before.push(rest[0]);
      above.push(rest[1]);
      let was;
      if (late) {
        for (let n = 0; n < 50 && new Set(held.map((p) => p.row)).size < 2; n++)
          await wait(100);
        pics.push(new Set(held.map((p) => p.row)).size);
        was = await rowsNow();
        fetched.push(around - askedBefore);
        letGo();
      } else
        grown.push(
          await page.evaluate(
            (ids) =>
              ids.filter((id) => {
                const el = document.getElementById(`message-${id}`);
                if (!el) return false;
                const more = document.createElement("div");
                more.style.height = "80px";
                el.appendChild(more);
                return true;
              }).length,
            self ? [id] : [hid(at - 1), hid(at - 3)],
          ),
        );
      await wait(1200);
      const y = await page.evaluate(
        ([id, fine]) => {
          const el = document.getElementById(`message-${id}`);
          if (!el) return "gone";
          const d =
            el.getBoundingClientRect().top -
            document
              .querySelector("[data-message-scroller]")
              .getBoundingClientRect().top;
          return fine ? Math.round(d * 100) / 100 : Math.round(d);
        },
        [id, late],
      );
      ys.push(y);
      if (late) {
        const now = await rowsNow();
        grew.push(
          was.rows
            .map((row, k) =>
              row && now.rows[k] ? Math.round(now.rows[k].h - row.h) : "gone",
            )
            .join("/"),
        );
        view.push(was.rows.every((row) => row?.inView) ? "yes" : "no");
        // Below before the pictures were let go: the newer rows, and how far they reach.
        newer.push(was.newer && was.below > 50 ? `yes:${was.below}` : "no");
      }
      tops.push((await look(page)).first?.id);
      await show("ch-random");
      await wait(800);
      places.push(await stored());
      await evict();
    }
    letGo();
    await context.close();
    lateVisit = null;
    const moved = Math.max(
      ...ys.map((y, i) => Math.round(Math.abs(y - before[i]) * 100) / 100),
    );
    return {
      wanted: id,
      scale: Number(process.env.DSF || 1),
      kept: places.every((p) => p === id),
      moved,
      stored: places.join(","),
      before: before.join(","),
      aboveEnds: above.join(","),
      y: ys.join(","),
      top: tops.join(","),
      grown: grown.join(",") || "-",
      asked: around,
      ...(late && {
        fetched: fetched.join(","),
        pics: pics.join(","),
        grew: grew.join(","),
        view: view.join(","),
        newer: newer.join(","),
      }),
    };
  },
  async blockedJump(browser) {
    const { context, page } = await open(browser, PORT, SIZE[0], SIZE[1], {
      total: 220,
      initial: 220,
    });
    await measureAll(page);
    await list(page, (l) => {
      l.scrollTop = l.scrollHeight;
    });
    await wait(1000);
    await page.evaluate(() => (window.__block = 400));
    await page.locator("#message-h-219").getByText("Message number 5.").click();
    await wait(3500);
    const y = await offset(page, hid(5)),
      gap = await endGap(page);
    const blocked = await page.evaluate(() => window.__blocked === true);
    const seen = await page.evaluate(() => window.__after ?? null);
    await send(page, [added(901)]);
    await wait(1200);
    const after = await endGap(page);
    await context.close();
    // first: the callback after the block that would first see a move of 1px; 0 if none of ten did.
    return {
      y,
      gap,
      after,
      blocked,
      first: seen ? seen.findIndex((d) => Math.abs(d) >= 1) + 1 : null,
      moved: seen?.join(","),
    };
  },
  // The case in which the released page once crashed: a small delete, a new message, a wheel step.
  async wheelAfter(browser) {
    const c = await rest(browser);
    const { page } = c;
    const box = await page
      .locator("[data-message-scroller]")
      .first()
      .boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await wait(300);
    await send(page, [del(c.n - 3), del(c.n - 12), added(900)]);
    await page.mouse.wheel(0, -100);
    await wait(1500);
    const y = await yOfRow(page, c.at.a.id);
    await c.context.close();
    return { moved: y === null ? "gone" : Math.round(y - c.at.a.y) };
  },
  // A wheel at a delete that takes the held row out of what is rendered, `by` up or down.
  // how: "measured", every row visited first and the wheel right after the delete (the case the
  // earlier code lost); "unmeasured", the same with rows away from the reader never drawn; "after",
  // the page held busy while the delete is drawn, the wheel then handled 2 to 4 frames after it (no real
  // wheel got in before the first frame; the unit tests cover that moment);
  // "end", so many rows go from below that the reader is left at the end.
  async seekWheel(browser, by, how) {
    let ctx, at, n;
    if (how === "measured") ({ at, n, ...ctx } = await rest(browser));
    else {
      ctx = await open(browser, PORT, SIZE[0], SIZE[1], {
        total: 220,
        initial: 220,
      });
      await list(ctx.page, (l) => {
        l.scrollTop = l.scrollHeight / 2;
      });
      await wait(1200);
      at = await look(ctx.page);
      n = Number(at.a.id.slice(-3));
    }
    const { page } = ctx;
    const busy = how === "after",
      end = how === "end";
    const box = await page
      .locator("[data-message-scroller]")
      .first()
      .boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await wait(300);
    await page.evaluate(
      ([id, block]) => {
        if (window.__c) window.__c.on = true;
        window.__trace = true;
        window.__gone = false;
        window.__armed = false;
        window.__drawn = false;
        window.__frames = 0;
        window.__first = null;
        window.__wheelAt = null;
        const l = document.querySelector("[data-message-scroller]");
        // How many frames after the delete was drawn the wheel is handled.
        l.addEventListener(
          "wheel",
          () => {
            window.__first ??= window.__drawn ? window.__frames : "before";
            window.__wheelAt ??= performance.now();
          },
          { capture: true, passive: true },
        );
        const row = (n) =>
          n.nodeType === 1 &&
          (n.id === `message-${id}` || n.querySelector(`[id="message-${id}"]`));
        new MutationObserver((records) => {
          if (records.some((r) => [...r.removedNodes].some(row)))
            window.__gone = true;
          if (!window.__armed || window.__drawn) return;
          window.__drawn = true;
          if (block) {
            const from = performance.now();
            while (performance.now() - from < block) {
              // busy
            }
          }
          const tick = () => {
            window.__frames++;
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }).observe(l, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["style"],
        });
      },
      [at.a.id, busy ? 500 : 0],
    );
    // One row far above goes, and 40 below the view; for "end", every row from the view's lower edge on.
    const first = end
      ? await list(
          page,
          (l, other) => {
            const bottom = l.getBoundingClientRect().bottom + 60;
            const past = [...l.querySelectorAll('[id^="message-h-"]')].find(
              (e) => e.getBoundingClientRect().bottom > bottom,
            );
            return past ? Number(past.id.slice(-3)) : other;
          },
          n + 15,
        )
      : n + 15;
    const sent = page.evaluate(
      async (actions) => {
        const { useChatStore } = await import("/src/stores/chat-store.ts");
        window.__armed = true;
        for (const action of actions) useChatStore.getState().dispatch(action);
      },
      [
        del(n - 100),
        ...Array.from({ length: end ? 220 - first : 40 }, (_, k) =>
          del(first + k),
        ),
      ],
    );
    if (busy) await wait(150);
    else await sent;
    await page.mouse.wheel(0, by);
    await sent;
    await wait(1500);
    const y = await yOfRow(page, at.a.id);
    // Where the reader is: the row at the top of the list and how far it starts from the edge.
    const state = await list(page, (l) => {
      const top = l.getBoundingClientRect().top;
      const el = [...l.querySelectorAll('[id^="message-h-"]')].find(
        (e) => e.getBoundingClientRect().bottom > top,
      );
      return {
        top: el
          ? `${el.id.slice(8)}@${Math.round(el.getBoundingClientRect().top - top)}`
          : "none",
        toEnd: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight),
      };
    });
    // Read before the further moves, which scroll the row out themselves.
    const [unmounted, framesBefore] = await page.evaluate(() => [
      window.__gone,
      window.__first,
    ]);
    // Every write virtua asked for after the wheel: toward its old target or not, and dropped or not.
    // Only the branch's copy records them.
    const writes =
      process.env.BUILD === "live"
        ? { seeks: "-", tried: "-", dropped: "-", passed: "-", otherTo: "-" }
        : await page.evaluate(() => {
            const hits = window.__c?.hits ?? [];
            const seekAt = hits.findIndex((h) => h[1] === "seek");
            const to = hits
              .map((h, i) => ({
                i,
                at: h[0],
                p: h[1].startsWith("to ") ? h[1].split(" ") : null,
              }))
              .filter((h) => h.p);
            const asked =
              seekAt < 0 ? null : Number(to.find((h) => h.i > seekAt)?.p[1]);
            const after = to.filter(
              (h) => window.__wheelAt !== null && h.at >= window.__wheelAt,
            );
            const old = after.filter(
              (h) =>
                Math.abs(
                  Number(h.p[1]) -
                    (h.p[2] === "undefined" ? asked : Number(h.p[2])),
                ) < 0.5,
            );
            return {
              seeks: hits.filter((h) => h[1] === "seek").length,
              tried: old.length,
              dropped: old.filter((h) => h.p[3] === "true").length,
              passed: old.filter((h) => h.p[3] !== "true").length,
              otherTo: after.length - old.length,
            };
          });
    // How far the end really is: every row from the reader's on is visited and its height added up.
    const real =
      how !== "unmeasured" && how !== "end"
        ? "-"
        : await list(
            page,
            async (l, n) => {
              window.__trace = false;
              const frame = () =>
                new Promise((r) =>
                  requestAnimationFrame(() => setTimeout(r, 0)),
                );
              const rows = () =>
                [...l.querySelectorAll("[data-row-id]")].map((el) => [
                  Number(el.dataset.rowId.slice(-3)),
                  el.getBoundingClientRect(),
                ]);
              const start = rows().find(([k]) => k === n);
              if (!start) return "no-row";
              const above = start[1].top - l.getBoundingClientRect().top;
              const h = {};
              const take = () => {
                for (const [k, r] of rows()) if (k >= n) h[k] = r.height;
              };
              take();
              for (
                let i = 0;
                i < 500 && l.scrollHeight - l.scrollTop - l.clientHeight >= 1;
                i++
              ) {
                l.scrollTop += l.clientHeight / 2;
                await frame();
                await frame();
                take();
              }
              const last = Math.max(...rows().map(([k]) => k));
              const tail =
                l.getBoundingClientRect().bottom -
                rows().find(([k]) => k === last)[1].bottom;
              return `${Math.round(Object.values(h).reduce((a, b) => a + b, 0) + above + tail - l.clientHeight)}/${Object.keys(h).length}rows`;
            },
            n,
          );
    await ctx.context.close();
    return {
      unmounted,
      framesBefore,
      start: n,
      moved: y === null ? "gone" : Math.round(y - at.a.y),
      top: state.top,
      toEnd: state.toEnd,
      real,
      ...writes,
    };
  },
};
// A jump asked with no frame drawn since rows changed (mode `noframe`, noframe.sh). One build, main. The page records
// what reached the list between the change and the jump's smooth write; a try where virtua heard a scroll event there
// was not in that state.
const WATCH = () => {
  const w = (window.__nf = { on: false, log: [], drawn: new Set() });
  const realRaf = window.requestAnimationFrame.bind(window);
  const realTimeout = window.setTimeout.bind(window);
  const mine = (el) => el.matches?.("[data-message-scroller]");
  const note = (what) => {
    if (w.on) w.log.push(what);
  };
  w.raf = realRaf;
  w.busy = (ms) => {
    const until = performance.now() + ms;
    while (performance.now() < until) {
      // blocked
    }
  };
  // Started before the change, so its callback is the first of every frame after it.
  w.count = () => {
    const tick = () => {
      note("frame");
      realRaf(tick);
    };
    realRaf(tick);
  };
  addEventListener(
    "scroll",
    (e) => {
      if (e.target instanceof Element && mine(e.target)) note("scroll");
    },
    true,
  );
  const scrollTo = Element.prototype.scrollTo;
  Element.prototype.scrollTo = function (...a) {
    if (a[0]?.behavior === "smooth" && mine(this)) note("write");
    return scrollTo.apply(this, a);
  };
  window.setTimeout = (fn, ms, ...rest) => {
    // The list's fallback for a smooth scroll that waits for the end of the one before.
    if (!w.on || ms !== 200 || fn?.name !== "go")
      return realTimeout(fn, ms, ...rest);
    note("armed");
    // Forced tries: the fallback runs at once, so that no frame can come first.
    if (w.hurry) {
      queueMicrotask(fn);
      return 0;
    }
    const timer = realTimeout(fn, ms, ...rest);
    w.armed?.();
    return timer;
  };
  // Every row ever drawn: virtua has measured these.
  new MutationObserver(() => {
    for (const row of document.querySelectorAll("[data-row-id]"))
      w.drawn.add(row.dataset.rowId);
  }).observe(document, { childList: true, subtree: true });
};

/** Where the reader rests, as a share of the list's height, and the row jumped to. */
const NOFRAME = {
  down: { from: 0.3, to: 540 },
  up: { from: 0.75, to: 345 },
  "older-down": { from: 0.3, to: 540, older: true },
  "older-up": { from: 0.75, to: 345, older: true },
  // A second delete lands while the fallback waits.
  "again-up": { from: 0.75, to: 345, again: true },
};

/** Change the rows as the app does, then ask for the jump as the app does. */
const changeAndAsk = async ({
  target,
  older,
  again,
  blocked,
  forced,
  hidden,
}) => {
  const w = window.__nf;
  const { useChatStore } = await import("/src/stores/chat-store.ts");
  const l = document.querySelector("[data-message-scroller]");
  const micro = () => new Promise((r) => queueMicrotask(r));
  // The server's broadcast of a delete, of the third row above the first one in view.
  const remove = () => {
    const top = l.getBoundingClientRect().top;
    const rows = [...l.querySelectorAll("[data-row-id]")]
      .map((row) => ({
        id: row.dataset.rowId,
        ...row.getBoundingClientRect().toJSON(),
      }))
      .sort((a, b) => a.top - b.top);
    const first = rows.findIndex((row) => row.bottom > top);
    w.log.push("change");
    useChatStore
      .getState()
      .dispatch({ type: "DELETE_MESSAGE", id: rows[first - 3].id });
  };
  const drawn = w.drawn.has(target);
  w.on = true;
  if (!hidden) {
    w.count();
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  }
  w.log.length = 0;
  const before = l.scrollTop;
  if (older) {
    w.log.push("change");
    useChatStore.getState().dispatch({
      type: "PREPEND_MESSAGES",
      channelId: "ch-general",
      hasMoreBefore: true,
      messages: older,
    });
  } else remove();
  // The list commits in a microtask.
  await micro();
  await micro();
  const shifted = Math.round(l.scrollTop - before);
  let second = again;
  w.armed = () => {
    if (second) {
      second = false;
      queueMicrotask(() => {
        remove();
        if (blocked) queueMicrotask(() => queueMicrotask(() => w.busy(300)));
      });
    } else if (blocked) w.busy(300);
  };
  if (forced) {
    w.hurry = true;
    window.requestAnimationFrame = (run) => {
      queueMicrotask(() => run(performance.now()));
      return 0;
    };
  }
  w.log.push("ask");
  window.dispatchEvent(
    new CustomEvent("jump-to-message", {
      detail: { channelId: "ch-general", messageId: target },
    }),
  );
  if (forced) {
    for (let i = 0; i < 100 && !w.log.includes("write"); i++) await micro();
    window.requestAnimationFrame = w.raf;
    w.hurry = false;
  } else if (blocked) w.busy(300);
  return { drawn, shifted };
};

/** True once neither the position nor the height has changed for `need` ms. */
const quiet = async (page, need = 1500) => {
  let last = null,
    still = 0;
  for (let t = 0; t < 8000 && still < need; t += 100) {
    await wait(100);
    const now = await list(page, (l) => `${l.scrollTop} ${l.scrollHeight}`);
    still = now === last ? still + 100 : 0;
    last = now;
  }
  return still >= need;
};

const landing = (page, target) =>
  list(
    page,
    (l, target) => {
      const w = window.__nf;
      w.on = false;
      const count = (part, what) => part.filter((x) => x === what).length;
      const ask = w.log.indexOf("ask");
      const change = w.log.lastIndexOf("change");
      const write = w.log.indexOf("write", change);
      const toAsk = change < ask ? w.log.slice(change + 1, ask) : null;
      const toWrite = write < 0 ? null : w.log.slice(change + 1, write);
      const seen = (part) =>
        part ? `${count(part, "frame")}f/${count(part, "scroll")}s` : "-";
      const row = l.querySelector(`[data-row-id="${target}"]`);
      // virtua centres its own box of the row, in the list without its padding.
      const box = row?.parentElement.getBoundingClientRect();
      const view = l.getBoundingClientRect();
      const height =
        l.clientHeight - parseFloat(getComputedStyle(l).paddingBottom);
      return {
        off: box
          ? Math.round(
              (box.top + box.height / 2 - view.top - height / 2) * 10,
            ) / 10
          : "gone",
        inview:
          box && box.bottom > view.top && box.top < view.top + l.clientHeight
            ? "yes"
            : "no",
        heard:
          toWrite === null
            ? "nowrite"
            : count(toWrite, "scroll")
              ? "yes"
              : "no",
        toask: seen(toAsk),
        towrite: seen(toWrite),
        armed: w.log.includes("armed") ? "yes" : "no",
        writes: count(w.log, "write"),
        changes: count(w.log, "change"),
      };
    },
    target,
  );

async function noframeTry(browser, name, { blocked, forced, hidden }) {
  const { from, to, older, again } = NOFRAME[name];
  const { context, page, errors } = await open(
    browser,
    PORT,
    SIZE[0],
    SIZE[1],
    {
      total: 600,
      initial: 300,
      watch: true,
    },
  );
  await list(
    page,
    (l, from) => {
      l.scrollTop = l.scrollHeight * from;
    },
    from,
  );
  await wait(1200);
  let other = null;
  if (hidden) {
    other = await context.newPage();
    await other.bringToFront();
    await wait(300);
  }
  const target = hid(to);
  const { drawn, shifted } = await page.evaluate(changeAndAsk, {
    target,
    older: older
      ? Array.from({ length: 50 }, (_, i) => message(250 + i, 600))
      : null,
    again: !!again,
    blocked,
    forced,
    hidden,
  });
  if (other) {
    await wait(800);
    await page.bringToFront();
  }
  const rested = await quiet(page);
  const out = await landing(page, target);
  await context.close();
  return {
    target,
    ...out,
    drawn: drawn ? "yes" : "no",
    shifted,
    rested: rested ? "yes" : "no",
    ...(errors.length && { pageerrors: errors.length }),
  };
}

const fields = (out) =>
  Object.entries(out)
    .map(([k, v]) => `${k} ${v}`)
    .join(" ");

/** Whether a page put behind another one stops drawing here. Nothing about it is faked. */
async function stopsDrawing(browser) {
  const { context, page } = await open(browser, PORT, SIZE[0], SIZE[1]);
  await page.evaluate(() => {
    window.__changes = 0;
    document.addEventListener("visibilitychange", () => window.__changes++);
  });
  const other = await context.newPage();
  await other.bringToFront();
  await wait(500);
  const seen = await page.evaluate(
    () =>
      new Promise((done) => {
        let frames = 0;
        const tick = () => {
          frames++;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        setTimeout(
          () =>
            done({
              state: document.visibilityState,
              changes: window.__changes,
              frames,
            }),
          1000,
        );
      }),
  );
  await context.close();
  return seen;
}

// Far jumps on one build (mode `jumps`, jumps.sh): where each lands, and for a case's first try that lands off, what
// wrote the position and which rows grew. The list asks for a picture of no known size only as its row mounts.
const JUMPS = {
  // The reader rests at `from` (a share of the list's height) and jumps to row `to`.
  d448: { from: 0.3, to: 448 }, // near, a picture of no known size 4 rows above the target
  d436: { from: 0.3, to: 436 }, // near, none near above
  d494: { from: 0.3, to: 494 }, // middle, one 4 rows above
  d540: { from: 0.3, to: 540 }, // far, one 4 rows above
  d552: { from: 0.3, to: 552 }, // far, none near above
  // The same jump with those pictures 2 px in size.
  "d540-small": { from: 0.3, to: 540, small: true },
  "d540-delete": { from: 0.3, to: 540, change: "delete" },
  "d540-older": { from: 0.3, to: 540, change: "older" },
  u345: { from: 0.75, to: 345 }, // the way up, none near above
  u356: { from: 0.75, to: 356 }, // the way up, one 4 rows above
  // 1 to 4 rows under the picture in h-536, served at once and 1.5 s late.
  d537: { from: 0.3, to: 537 },
  d538: { from: 0.3, to: 538 },
  d539: { from: 0.3, to: 539 },
  "d537-late": { from: 0.3, to: 537, late: 1500 },
  "d538-late": { from: 0.3, to: 538, late: 1500 },
  "d539-late": { from: 0.3, to: 539, late: 1500 },
  "d540-late": { from: 0.3, to: 540, late: 1500 },
  // A second delete while the jump waits, and a blocked main thread.
  again: {
    from: 0.75,
    to: 345,
    change: "delete",
    blocked: true,
    again: true,
  },
  block: { from: 0.75, to: 345, change: "delete", blocked: true },
  "u345-delete": { from: 0.75, to: 345, change: "delete" },
  // A press in the middle of the list while the jump glides.
  "d552-press": { from: 0.3, to: 552, press: true },
};

// Under the picture in h-536, and going up under the one in h-352: 1 to 4 rows. `after`: that picture, like every
// one asked for once the jump is, is served so many ms after the list first rests.
for (const [to, from] of [537, 538, 539, 540, 353, 354, 355, 356].map((to) => [
  to,
  to > 500 ? 0.3 : 0.75,
])) {
  const name = `${to > 500 ? "d" : "u"}${to}`;
  JUMPS[name] ??= { from, to };
  for (const after of [500, 1500])
    JUMPS[`${name}-a${after}`] = { from, to, after };
}
// Judged by the target's top edge (`topTry`). h-536 has a picture of no known size of its own; h-028 lies two rows
// from the end of the page fetched round it.
JUMPS["d536-own"] = { from: 0.3, to: 536, top: true, own: true };
JUMPS["det-end"] = { to: 28, top: true, detached: true };

// A sized picture just above the target.
JUMPS.d550 = { from: 0.3, to: 550 };
JUMPS.u346 = { from: 0.75, to: 346 };

/**
 * Put into the page before the jump: a record of every write of the list's position and of every row's growth, in the
 * order they happen. It uses the page alone, so it reads a built app too. `target` is the row element's id; `names`
 * may give short names for row ids. Reading the layout here can move a frame's work earlier.
 */
const TRACE = ({ target, names }) => {
  const l = document.querySelector("[data-message-scroller]");
  const r = Math.round;
  const t0 = performance.now();
  const t = (window.__tr = {
    lines: [],
    frame: 0,
    writes: 0,
    heights: new Map(),
    grew: [],
    on: true,
  });
  const say = (text) => {
    if (t.on && t.lines.length < 700)
      t.lines.push(
        `f${t.frame} ${r(performance.now() - t0)}ms ${text}`.slice(0, 240),
      );
  };
  t.say = say;
  const name = (id) => names?.[id.slice(8)] ?? id.slice(8);
  const rows = () => l.querySelectorAll('[id^="message-"]');
  // The list library's box of a row: the nearest one it positions.
  const boxes = new WeakMap();
  const box = (row) => {
    let el = boxes.get(row);
    if (el?.contains(row)) return el;
    el = row;
    while (
      el.parentElement &&
      el.parentElement !== l &&
      getComputedStyle(el).position !== "absolute"
    )
      el = el.parentElement;
    boxes.set(row, el);
    return el;
  };
  // Where the target lies in the content (`y`), its centre from the view's (`off`), and the position that would
  // centre it (`need`).
  const place = () => {
    const row = document.getElementById(target);
    if (!row) return { y: "-", off: "-", need: "-" };
    const b = box(row).getBoundingClientRect();
    const v = l.getBoundingClientRect();
    const height =
      l.clientHeight - parseFloat(getComputedStyle(l).paddingBottom);
    const y = b.top - v.top + l.scrollTop;
    return {
      y: r(y),
      off: r(b.top + b.height / 2 - v.top - height / 2),
      need: r(y + b.height / 2 - height / 2),
    };
  };
  // Picture rows down to the target, the last eight, with their height now.
  const pictures = () => {
    const to = document.getElementById(target);
    return (
      [...rows()]
        .filter(
          (row) =>
            row.querySelector('img[src*="nodim-"], img[src*="attachments"]') &&
            (!to || row.compareDocumentPosition(to) & 4),
        )
        .slice(-8)
        .map(
          (row) =>
            `${name(row.id)}:${r(box(row).getBoundingClientRect().height)}`,
        )
        .join(" ") || "-"
    );
  };
  // "file:function" of the served code on the stack, nearest first; the probe's own frames have no address.
  const frame = (line) => {
    const m = line.match(
      /^\s*(?:at (?:async )?(?:(.*?) \()?|([^@]*)@)\w+:\/\/[^/]+\/(?:[^?\s):]*\/)?([^/?\s):]+)(?:\?[^:\s)]*)?:\d+:\d+/,
    );
    return m && `${m[3]}:${m[1] || m[2] || "?"}`;
  };
  Error.stackTraceLimit = 30;
  const who = () =>
    (new Error().stack || "")
      .split("\n")
      .map(frame)
      .filter(Boolean)
      .slice(0, 4)
      .join("<");
  // The list puts its own `scrollTo` and `scrollBy` on the element, over what it found there: wrap those.
  for (const kind of ["scrollTo", "scrollBy"]) {
    const real = l[kind];
    Object.defineProperty(l, kind, {
      configurable: true,
      writable: true,
      value: (...a) => {
        const smooth = a[0]?.behavior === "smooth";
        const before = r(l.scrollTop);
        if (smooth) t.writes++;
        if (t.on) {
          const p = place();
          say(
            `${kind}${smooth ? " SMOOTH" : ""} ${r(a[0]?.top ?? a[1])} at ${before}, h ${l.scrollHeight}; target lies at ${p.y}, centred at ${p.need}; by ${who()}`,
          );
          if (smooth) say(`  picture rows then: ${pictures()}`);
        }
        real.apply(l, a);
      },
    });
  }
  const native = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollTop",
  );
  Object.defineProperty(l, "scrollTop", {
    configurable: true,
    get: () => native.get.call(l),
    set: (value) => {
      if (t.on)
        say(`scrollTop= ${r(value)} at ${r(native.get.call(l))} by ${who()}`);
      native.set.call(l, value);
    },
  });
  document.addEventListener(
    "load",
    (e) => {
      const row = e.target.closest?.('[id^="message-"]');
      if (row && l.contains(row)) say(`picture loaded in ${name(row.id)}`);
    },
    true,
  );
  l.addEventListener("scrollend", () => {
    const p = place();
    say(`scrollend at ${r(l.scrollTop)}; target ${p.off} from the middle`);
  });
  for (const type of ["wheel", "pointerdown", "touchstart", "keydown"])
    window.addEventListener(type, () => say(`input ${type}`), true);
  // Each row's height as it is put in, and each change of 40 px or more after that.
  const sizes = new ResizeObserver((entries) => {
    for (const { target: row } of entries) {
      if (!row.isConnected) continue;
      const h = r(box(row).getBoundingClientRect().height);
      const was = t.heights.get(row.id);
      t.heights.set(row.id, h);
      if (was === undefined || Math.abs(h - was) < 40) continue;
      const p = place();
      say(
        `row ${name(row.id)} grew ${was}>${h}, its top ${r(box(row).getBoundingClientRect().top - l.getBoundingClientRect().top)} from the view's; target lies at ${p.y}, ${p.off} from the middle`,
      );
      t.grew.push({ id: name(row.id), by: h - was, after: t.writes > 0 });
    }
  });
  const seen = new WeakSet();
  const watch = () => {
    if (!t.on) return;
    for (const row of rows()) {
      if (seen.has(row)) continue;
      seen.add(row);
      if (!t.heights.has(row.id))
        t.heights.set(row.id, r(box(row).getBoundingClientRect().height));
      sizes.observe(row);
    }
  };
  watch();
  new MutationObserver(watch).observe(l, { childList: true, subtree: true });
  let last = "",
    top = l.scrollTop;
  const tick = () => {
    if (!t.on) return;
    t.frame++;
    const p = place();
    const key = `${p.y} ${l.scrollHeight}`;
    const now = l.scrollTop;
    // A line where the target or the height moved, and every 10th frame of a moving list.
    if (key !== last || (t.frame % 10 === 0 && now !== top))
      say(
        `top ${r(now)}, h ${l.scrollHeight}; target lies at ${p.y}, ${p.off} from the middle`,
      );
    last = key;
    top = now;
    requestAnimationFrame(tick);
  };
  const p = place();
  say(
    `before: top ${r(top)}, h ${l.scrollHeight}, view ${l.clientHeight}; target lies at ${p.y}`,
  );
  requestAnimationFrame(tick);
};

/** Dev server only: when the list's jump starts and ends, and by which of its methods. */
const HOLD = async () => {
  const { ListHold } = await import("/src/components/chat/list-hold.ts");
  const t = window.__tr;
  for (const name of Object.getOwnPropertyNames(ListHold.prototype)) {
    const real = Object.getOwnPropertyDescriptor(
      ListHold.prototype,
      name,
    ).value;
    if (name === "constructor" || typeof real !== "function") continue;
    ListHold.prototype[name] = function (...a) {
      const had = !!this.jump;
      if (["aimed", "askAgain", "halt"].includes(name)) t.say(`hold.${name}`);
      const out = real.apply(this, a);
      if (!had && this.jump) t.say(`jump started in ${name}`);
      if (had && !this.jump) t.say(`jump ended in ${name}`);
      return out;
    };
  }
};

/** Dev server with the library hooked (virtua-hook.cjs): what the list library decided. */
const VHOOK = async (target) => {
  const { useChatStore } = await import("/src/stores/chat-store.ts");
  const t = window.__tr;
  const r = Math.round;
  const messages = () => useChatStore.getState().messages;
  // Its rows are the messages, by number.
  const name = (i) => messages()[i]?.id ?? `#${i}`;
  window.__v = (kind, d) => {
    if (!t.on) return;
    t.virtua = true;
    if (kind === "freeze")
      return t.say(
        `virtua fixes rows ${name(d.range[0])}..${name(d.range[1])} for top ${r(d.top)}, view ${d.view}; the last counts ${r(d.size)} px`,
      );
    if (kind === "write")
      return t.say(`virtua write${d.smooth ? " SMOOTH" : ""} ${r(d.top)}`);
    if (kind === "correct")
      return t.say(
        `virtua applies a correction of ${r(d.by)}${d.shift ? " (shift)" : ""}`,
      );
    if (kind === "end")
      return t.say(
        `virtua scroll end: held back ${r(d.pending)}, direction ${d.direction}, mode ${d.mode}`,
      );
    const at = messages().findIndex((m) => m.id === target);
    const big = d.rows.filter(([, was, is]) => Math.abs(is - was) >= 100);
    if (!big.length) return;
    const list = (part) =>
      part
        .slice(-6)
        .map(([i, was, is]) => `${name(i)}${is > was ? "+" : ""}${r(is - was)}`)
        .join(",") || "-";
    // mode 0 native, 1 a scripted scroll, 2 rows added or removed above
    t.say(
      `virtua sizes, mode ${d.mode}, anchor ${name(d.anchor)}, correction ${r(d.moved)} (held back so far ${r(d.pending)}): above anchor ${list(big.filter(([i]) => i < d.anchor))}; anchor to target ${list(big.filter(([i]) => i >= d.anchor && i < at))}; from target on ${big.filter(([i]) => i >= at).length}`,
    );
  };
};

/** Ask for the jump as the app does, with no change of rows. */
const askOnly = (target) => {
  window.dispatchEvent(
    new CustomEvent("jump-to-message", {
      detail: { channelId: "ch-general", messageId: target },
    }),
  );
};

/** A press on the list once it has started to move. */
async function pressOnGlide(page, began) {
  const box = await page
    .locator("[data-message-scroller]")
    .first()
    .boundingBox();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
  await list(page, (l) =>
    l.addEventListener(
      "pointerdown",
      (e) => {
        const on = e.target === l ? "list" : "row";
        window.__press = { top: l.scrollTop, on };
        window.__tr?.say(`PRESS on ${on} at ${Math.round(l.scrollTop)}`);
      },
      { capture: true, once: true },
    ),
  );
  for (let i = 0; i < 200; i++) {
    if (Math.abs((await list(page, (l) => l.scrollTop)) - began) > 20) break;
    await wait(10);
  }
  await page.mouse.down();
  await page.mouse.up();
}

async function jumpTry(
  browser,
  { from, to, small, late, after, change, blocked, again, press },
) {
  const { context, page, errors } = await open(
    browser,
    PORT,
    SIZE[0],
    SIZE[1],
    { total: 600, initial: 300, watch: true, video: process.env.CLIP },
  );
  // Set as the jump is asked for: pictures asked for from then on wait for it.
  let gate = null;
  let release = () => {};
  if (small || late || after)
    await page.route(/\/scroll-img\/nodim-/, async (route) => {
      if (late) await wait(late);
      if (gate) {
        await gate;
        // The wait for the rest has taken 300 ms of it.
        await wait(Math.max(0, after - 300));
      }
      await route
        .fulfill({
          body: small ? grey(2, 2) : png,
          contentType: "image/png",
        })
        .catch(() => {});
    });
  await list(
    page,
    (l, from) => {
      l.scrollTop = l.scrollHeight * from;
    },
    from,
  );
  await wait(800);
  const target = hid(to);
  await page.evaluate(TRACE, { target: `message-${target}` });
  await page.evaluate(HOLD);
  await page.evaluate(VHOOK, target);
  if (after) gate = new Promise((resolve) => (release = resolve));
  const began = await list(page, (l) => l.scrollTop);
  if (!change) await page.evaluate(askOnly, target);
  else
    await page.evaluate(changeAndAsk, {
      target,
      older:
        change === "older"
          ? Array.from({ length: 50 }, (_, i) => message(250 + i, 600))
          : null,
      again: !!again,
      blocked: !!blocked,
      forced: false,
      hidden: false,
    });
  if (press) await pressOnGlide(page, began);
  if (after) {
    for (let i = 0; i < 100; i++) {
      if ((await list(page, (l) => l.scrollTop)) !== began) break;
      await wait(50);
    }
    await quiet(page, 300);
    release();
  }
  const rested = await quiet(
    page,
    late || after || process.env.PASS ? 2000 : 1000,
  );
  // How far the list still went after the press, and what took it.
  const pressed =
    press &&
    (await list(page, (l) => {
      const p = window.__press;
      return p ? `${p.on}:${Math.round(l.scrollTop - p.top)}` : "none";
    }));
  const out = await list(
    page,
    (l, target) => {
      const t = window.__tr;
      t.say("END");
      t.on = false;
      const row = l.querySelector(`[data-row-id="${target}"]`);
      const box = row?.parentElement.getBoundingClientRect();
      const view = l.getBoundingClientRect();
      const height =
        l.clientHeight - parseFloat(getComputedStyle(l).paddingBottom);
      return {
        off: box
          ? Math.round(
              (box.top + box.height / 2 - view.top - height / 2) * 10,
            ) / 10
          : "gone",
        inview:
          box && box.bottom > view.top && box.top < view.top + l.clientHeight
            ? "yes"
            : "no",
        writes: t.writes,
        virtua: t.virtua ? "yes" : "no",
        // Growth of rows above the target; "a" after the first smooth write, "b" before it.
        grew:
          t.grew
            .filter((g) => g.id < target)
            .slice(-6)
            .map((g) => `${g.id}+${g.by}${g.after ? "a" : "b"}`)
            .join(",") || "-",
        trace: t.lines,
      };
    },
    target,
  );
  // A second look a second on: the place asked for is to be held still.
  if (process.env.PASS) {
    await wait(1000);
    out.later = await list(
      page,
      (l, target) => {
        const row = l.querySelector(`[data-row-id="${target}"]`);
        const box = row?.parentElement.getBoundingClientRect();
        const height =
          l.clientHeight - parseFloat(getComputedStyle(l).paddingBottom);
        return box
          ? Math.round(
              (box.top +
                box.height / 2 -
                l.getBoundingClientRect().top -
                height / 2) *
                10,
            ) / 10
          : "gone";
      },
      target,
    );
  }
  const video = process.env.CLIP && page.video();
  const words = video ? await page.locator("body").innerText() : "";
  await context.close();
  if (video) {
    const shown =
      !renamed || new RegExp(`\\b(${renamed.join("|")})\\b`, "i").test(words);
    if (shown || !/\bRobin\b/.test(words))
      throw new Error("the clip shows the fixture's own name: not saved");
    await video.saveAs(process.env.CLIP);
  }
  return {
    target,
    ...out,
    ...(press && { pressed }),
    rested: rested ? "yes" : "no",
    ...(errors.length && {
      pageerrors: errors.length,
      pageerror: errors[0],
    }),
  };
}

/**
 * A jump whose target is measured by its top edge, from the arrival on: `own`, the target's picture of no known size
 * loads then; `detached`, a jump into the last half screen of a fetched page, whose newer page lands then.
 */
async function topTry(browser, { from, to, own, detached }) {
  const { context, page, net, errors } = await open(
    browser,
    PORT,
    SIZE[0],
    SIZE[1],
    { total: 600, initial: 300, serveAfter: !!detached },
  );
  const target = hid(to);
  let release = () => {};
  const gate = new Promise((resolve) => (release = resolve));
  if (own)
    await page.route(new RegExp(`/scroll-img/nodim-${to}\\.png`), async (r) => {
      await gate;
      await r.fulfill({ body: png, contentType: "image/png" }).catch(() => {});
    });
  if (detached) net.gate = gate;
  else
    await list(
      page,
      (l, from) => {
        l.scrollTop = l.scrollHeight * from;
      },
      from,
    );
  await wait(800);
  const began = await list(page, (l) => l.scrollTop);
  await page.evaluate(askOnly, target);
  if (own)
    for (let i = 0; i < 100; i++) {
      if ((await list(page, (l) => l.scrollTop)) !== began) break;
      await wait(50);
    }
  await page.locator(`#message-${target}`).waitFor({ timeout: 8000 });
  await quiet(page, 300);
  // The list asks for the newer page at a rest after a scroll, and the jump's own scroll can come before it listens.
  if (detached && !net.newer) {
    await list(page, (l) => l.dispatchEvent(new Event("scroll")));
    await wait(400);
  }
  const look = () =>
    list(
      page,
      (l, target) => {
        const view = l.getBoundingClientRect();
        const row = l.querySelector(`[data-row-id="${target}"]`);
        const message = document.getElementById(`message-${target}`);
        const box = row?.parentElement.getBoundingClientRect();
        const height =
          l.clientHeight - parseFloat(getComputedStyle(l).paddingBottom);
        return {
          top: message ? message.getBoundingClientRect().top - view.top : NaN,
          row: box ? box.height : NaN,
          off: box ? box.top + box.height / 2 - view.top - height / 2 : NaN,
          all: l.scrollHeight,
          gap: l.scrollHeight - l.scrollTop - l.clientHeight,
        };
      },
      target,
    );
  const was = await look();
  const asked = net.newer;
  release();
  if (detached)
    await page
      .waitForFunction(
        async () =>
          (await import("/src/stores/chat-store.ts")).useChatStore
            .getState()
            .messages.some((m) => m.id === "h-030"),
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
  const rested = await quiet(page, 1000);
  const now = await look();
  await wait(1000);
  const later = await look();
  await context.close();
  const r = (n) => Math.round(n * 10) / 10;
  return {
    target,
    moved: r(now.top - was.top),
    later: r(later.top - was.top),
    at: r(was.top),
    off: r(was.off),
    // What was to happen did: the picture made the row taller, or rows landed below a list that stood at its end.
    valid: (
      own
        ? now.row - was.row > 100
        : asked > 0 && was.gap < 1 && now.all - was.all > 100
    )
      ? "yes"
      : "no",
    ...(own && { grew: r(now.row - was.row) }),
    ...(detached && { gap: r(was.gap), asked, below: r(now.all - was.all) }),
    rested: rested ? "yes" : "no",
    ...(errors.length && {
      pageerrors: errors.length,
      pageerror: errors[0],
    }),
  };
}

/** An error's text without addresses or paths. */
const scrub = (text) =>
  String(text)
    .replace(/\b\w+:\/\/[^\s'")]+/g, "<address>")
    .replace(/(?:[A-Za-z]:)?(?:[\\/][\w.@-]+){2,}/g, "<path>")
    .replace(/\s+/g, " ")
    .slice(0, 120);

for (const engine of ENGINES) {
  const browser = await (engine === "firefox" ? firefox : chromium).launch({
    headless: true,
    ...(engine === "firefox"
      ? { firefoxUserPrefs: { "media.volume_scale": "0.0" } }
      : { args: ["--mute-audio"] }),
  });
  const tag = `${process.env.BUILD || "fix"} ${engine} ${SIZE.join("x")}${process.env.CPU ? ` cpu${process.env.CPU}` : ""}${process.env.BUSY ? ` busy${process.env.BUSY}` : ""}`;
  const guard = (p) => p.catch((e) => ({ error: failed(e) }));
  const WHEELS = [-100, 100]
    .flatMap((by) =>
      ["measured", "unmeasured", "after", "end"].map((how) => [
        "seekWheel",
        by,
        how,
      ]),
    )
    // "up:measured,down:end" picks cases.
    .filter(
      ([, by, how]) =>
        !process.env.WHEEL ||
        process.env.WHEEL.split(",").includes(
          `${by < 0 ? "up" : "down"}:${how}`,
        ),
    );
  if (MODE === "noframe") {
    const forced = process.env.FORCED === "1";
    for (const name of (process.env.CASES || "up").split(",")) {
      if (name === "hidden") {
        const seen = await guard(stopsDrawing(browser));
        const stops =
          seen.state === "hidden" && seen.changes > 0 && seen.frames < 3;
        console.log(
          `HIDDEN ${tag}: ${stops ? "tried" : "left out"}; behind another page: ${fields(seen)}`,
        );
        if (!stops) continue;
      }
      // Each try in a fresh page, with its control: the same without the block.
      const which = name === "hidden" ? "up" : name;
      for (let i = 1; i <= RUNS; i++)
        for (const blocked of [true, false]) {
          const got = await guard(
            noframeTry(browser, which, {
              blocked,
              forced: forced && blocked,
              hidden: name === "hidden",
            }),
          );
          for (const c of browser.contexts()) await c.close().catch(() => {});
          console.log(
            `TRY ${tag} ${name} ${i} ${blocked ? (forced ? "forced" : "blocked") : "control"}: ${fields(got)}`,
          );
        }
    }
  }
  if (MODE === "jumps") {
    let told = false;
    for (const name of (process.env.CASES || "d540").split(",")) {
      const offs = [];
      let traced = false;
      let held = 0;
      let void_ = 0;
      for (let i = 1; i <= RUNS; i++) {
        const got = await guard(
          JUMPS[name]
            ? (JUMPS[name].top ? topTry : jumpTry)(browser, JUMPS[name])
            : Promise.reject(new Error("unknown case")),
        );
        for (const c of browser.contexts()) await c.close().catch(() => {});
        const { trace, pageerror, ...out } = got;
        console.log(`TRY ${tag} ${name} ${i}: ${fields(out)}`);
        if (pageerror && !told) {
          told = true;
          console.log(`PAGEERROR ${tag}: ${scrub(pageerror)}`);
        }
        if (got.error) continue;
        if (JUMPS[name].top) {
          offs.push(out.moved);
          if (out.valid !== "yes") void_++;
          else if ([out.moved, out.later].every((o) => Math.abs(o) <= 1))
            held++;
          continue;
        }
        offs.push(out.off);
        if ([out.off, out.later].every((o) => Math.abs(o) <= 8)) held++;
        // The first try, and the first that lands off.
        const off = out.off === "gone" || Math.abs(out.off) > 50;
        if (i > 1 && (traced || !off)) continue;
        traced ||= off;
        const kept =
          trace.length > 220
            ? [...trace.slice(0, 150), "...", ...trace.slice(-60)]
            : trace;
        for (const line of kept) console.log(`TRACE ${name} ${i} ${line}`);
      }
      const right = offs.filter((o) => o !== "gone" && Math.abs(o) <= 50);
      console.log(
        JUMPS[name]?.top
          ? `SUMMARY ${tag} ${name}: tries ${offs.length}/${RUNS}, top moved ${offs.join(",") || "-"}, within 1 px twice ${held}, void ${void_}`
          : `SUMMARY ${tag} ${name}: tries ${offs.length}/${RUNS}, right ${right.length}, off ${offs.join(",") || "-"}${process.env.PASS ? `, within 8 px twice ${held}` : ""}`,
      );
      if (offs.length < RUNS || void_) process.exitCode = 1;
    }
  }
  if (MODE === "points")
    for (const [name, ...args] of [
      ["olderJump", false],
      ["olderJump", true],
      ["savedPlace", false],
      ["savedPlace", true],
      ["blockedJump"],
      ["wheelAfter"],
      ...WHEELS,
      ...(process.env.ONLY === "olderSaved" ? [["olderSaved"]] : []),
      ...(process.env.ONLY === "returns"
        ? (process.env.RETURNS || "older,cached,end")
            .split(",")
            .map((k) => ["returns", k])
        : []),
    ].filter(
      ([n]) =>
        !(process.env.DROP || "").split(",").includes(n) &&
        (!process.env.ONLY || n === process.env.ONLY),
    )) {
      const got = [];
      for (let i = 0; i < RUNS; i++) {
        got.push(await guard(POINTS[name](browser, ...args)));
        // A failed run leaves its page open.
        for (const c of browser.contexts()) await c.close().catch(() => {});
      }
      const label =
        name === "returns"
          ? `${name} ${args[0]}`
          : name === "olderJump"
            ? `${name} ${args[0] ? "with older page" : "alone"}`
            : name === "savedPlace"
              ? `${name} ${args[0] ? "late rows" : "cached"}`
              : name === "seekWheel"
                ? `${name} ${args[0] < 0 ? "up" : "down"} ${args[1]}`
                : name;
      console.log(
        `POINT ${tag} ${label}: ${got
          .map((x) =>
            Object.entries(x)
              .map(([k, v]) => `${k} ${v}`)
              .join(" "),
          )
          .join(" | ")}`,
      );
    }
  if (MODE === "cost")
    for (const kind of WHICH) {
      const r = [];
      for (let i = 0; i < RUNS; i++) {
        const x = await guard(cases.cost(browser, kind));
        r.push(x);
        const c = x.counts;
        console.log(
          `RUN ${tag} ${kind} ${i + 1}: ${x.error ? `failed: ${x.error}` : `longest ${x.longest}ms moved ${x.moved}px`}${c ? `; most in one frame: ${say(c.most)}` : ""}${c?.stalledFrames.map((f) => `; FRAME>500 ${say(f)}`).join("") ?? ""}${c?.stalledTasks.map((f) => `; TASK>500 ${say(f)}`).join("") ?? ""}`,
        );
      }
      const range = (k) => {
        const v = r.map((x) => x[k]).filter((x) => typeof x === "number");
        return v.length ? `${Math.min(...v)}..${Math.max(...v)}` : "-";
      };
      console.log(
        `STALLS ${tag} ${kind}: ${r.filter((x) => x.stalls?.length).length} of ${r.filter((x) => !x.error).length} runs had a frame over 500 ms [${r.flatMap((x) => x.stalls ?? []).join(" ")}]; longest per run [${r.map((x) => x.longest ?? x.error).join(" ")}]`,
      );
      console.log(
        `COST ${tag} ${kind} (${r.filter((x) => !x.error).length}/${RUNS}): rows measured ${range("rows")}; longest frame ${range("longest")}ms; frames>25ms ${range("over")}; reader row moved ${range("moved")}px (gone ${r.filter((x) => x.moved === null).length}); height change ${range("sh")}px; thumb ${range("thumb")}%${r.find((x) => x.error)?.error ? ` ERR ${r.find((x) => x.error).error}` : ""}`,
      );
    }
  if (MODE === "scroll")
    for (const how of ["wheel", "key"])
      for (const kind of WHICH)
        for (let i = 0; i < RUNS; i++) {
          console.log(
            `SCROLL ${tag} ${how} ${kind}: ${JSON.stringify(await guard(cases.scroll(browser, kind, how)))}`,
          );
        }
  if (MODE === "edge") {
    const names = (process.env.KINDS_EDGE || Object.keys(EDGE).join(",")).split(
      ",",
    );
    for (const name of names)
      for (const deleted of ["away", "editAbove", "growCutRow"].includes(name)
        ? [false, true]
        : [true]) {
        const r = [];
        for (let i = 0; i < RUNS; i += 4)
          r.push(
            ...(await Promise.all(
              Array.from({ length: Math.min(4, RUNS - i) }, async () => {
                try {
                  const c = await rest(browser);
                  if (process.env.TRACE)
                    console.log(`TRACE rest ${JSON.stringify(c.at)}`);
                  const out = await EDGE[name](c, deleted);
                  await c.context.close();
                  return out;
                } catch (e) {
                  return { error: e.message.slice(0, 100) };
                }
              }),
            )),
          );
        const moved = r
          .map((x) => x.moved)
          .filter((x) => typeof x === "number");
        console.log(
          `EDGE ${tag} ${name}${deleted ? "" : " (no earlier delete)"}: ${r.filter((x) => x.error || x.moved === null || Math.abs(x.moved) >= 1).length}/${r.length} moved; px ${moved.length ? `${Math.min(...moved)}..${Math.max(...moved)}` : "-"}; row gone ${r.filter((x) => x.moved === null).length}; frames elsewhere ${Math.min(...r.map((x) => x.off ?? 0))}..${Math.max(...r.map((x) => x.off ?? 0))}; worst px ${Math.min(...r.map((x) => x.worst ?? 0))}..${Math.max(...r.map((x) => x.worst ?? 0))} (${r.filter((x) => (x.off ?? 0) > 0).length}/${r.length} runs); row not on screen ${Math.max(...r.map((x) => x.lost ?? 0))} frames${r.find((x) => x.error) ? ` ERR ${r.find((x) => x.error).error}` : ""}`,
        );
      }
  }
  // A delete lands D ms after the reader's wheel step or PageUp: is their scroll still made?
  if (MODE === "kick")
    for (const how of ["wheel", "key"]) {
      const seenWrites = new Set();
      const run = async (i, count) => {
        const ctx = await open(browser, PORT, SIZE[0], SIZE[1]);
        const { page } = ctx;
        const box = await page
          .locator("[data-message-scroller]")
          .first()
          .boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        for (let k = 0; k < 4; k++) {
          await page.mouse.wheel(0, -350);
          await wait(150);
        }
        await wait(1200);
        if (how === "key") {
          await page.mouse.click(box.x + 6, box.y + box.height / 2);
          await wait(300);
        }
        const at = await look(page);
        const n = Number(at.a.id.slice(-3));
        await page.evaluate(
          async ([ids, delay]) => {
            const { useChatStore } = await import("/src/stores/chat-store.ts");
            for (const t of ["wheel", "keydown"])
              addEventListener(
                t,
                () =>
                  setTimeout(() => {
                    for (const id of ids)
                      useChatStore
                        .getState()
                        .dispatch({ type: "DELETE_MESSAGE", id });
                  }, delay),
                { once: true, capture: true, passive: true },
              );
          },
          [count ? [hid(n - 14), hid(n - 15)] : [], [0, 4, 8, 16, 32][i % 5]],
        );
        // What script moves the list, so the rest of the movement is the reader's own.
        await list(page, (l) => {
          window.__by = 0;
          window.__writes = [];
          const counted = (what, run) => {
            const from = l.scrollTop;
            run();
            window.__by += l.scrollTop - from;
            window.__writes.push(
              `${what} moved ${Math.round(l.scrollTop - from)}`,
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
              counted("scrollTop=", () => prop.set.call(this, v));
            },
          });
          for (const name of ["scrollTo", "scrollBy"]) {
            const real = l[name];
            l[name] = function (...a) {
              counted(
                `${name} ${Math.round(a[0]?.top ?? 0)} ${a[0]?.behavior ?? ""}`,
                () => real.apply(this, a),
              );
            };
          }
          window.__from = l.scrollTop;
        });
        if (how === "key") await page.keyboard.press("PageUp");
        else await page.mouse.wheel(0, -200);
        await wait(1500);
        const own = await list(
          page,
          (l) => l.scrollTop - window.__from - window.__by,
        );
        const writes = await page.evaluate(() => window.__writes.join(", "));
        if (Math.abs(own) < 2 && !seenWrites.has(writes)) {
          seenWrites.add(writes);
          console.log(`  lost with writes: ${writes}`);
        }
        await ctx.context.close();
        return own;
      };
      const want = await run(0, 0);
      const got = [];
      for (let i = 0; i < RUNS; i++)
        got.push(await run(i, 1).catch(() => "error"));
      const lost = got.filter(
        (x) => typeof x !== "number" || Math.abs(x - want) >= 2,
      );
      console.log(
        `KICK ${tag} ${how}: reader's scroll ${Math.round(want)}px; lost or cut short ${lost.length}/${got.length}${
          lost.length
            ? ` [${lost
                .slice(0, 10)
                .map((x) => (typeof x === "number" ? Math.round(x) : x))
                .join(" ")}]`
            : ""
        }`,
      );
    }
  // B: a smooth jump virtua gives up on (sizes arrive late), then a new message.
  if (MODE === "stuck") {
    const r = [];
    for (let i = 0; i < RUNS; i++)
      r.push(
        await guard(
          (async () => {
            const { context, page } = await open(
              browser,
              PORT,
              SIZE[0],
              SIZE[1],
              { total: 220, initial: 220 },
            );
            const fromEnd = () =>
              list(page, (l) =>
                Math.round(l.scrollHeight - l.scrollTop - l.clientHeight),
              );
            await wait(800);
            await page.evaluate(() => (window.__slow = true));
            await page
              .locator("#message-h-219")
              .getByText("Message number 5.")
              .click();
            await wait(2500);
            const jumped = await fromEnd();
            await page.evaluate(() => (window.__slow = false));
            await wait(800);
            await send(page, [added(900)]);
            await wait(1200);
            const after = await fromEnd();
            await context.close();
            return { jumped, after };
          })(),
        ),
      );
    const stayed = r.filter((x) => x.jumped <= 12);
    console.log(
      `STUCK ${tag}: jump never scrolled ${stayed.length}/${r.length}; of those not following the new message ${stayed.filter((x) => x.after > 1).length} [${r.map((x) => x.error ?? `${x.jumped}/${x.after}`).join(" ")}]`,
    );
  }
  // A spin of six wheel steps with a delete in the middle: is one step lost, or the rest too?
  if (MODE === "spin") {
    const run = async (i, count) => {
      const ctx = await open(browser, PORT, SIZE[0], SIZE[1]);
      const { page } = ctx;
      const box = await page
        .locator("[data-message-scroller]")
        .first()
        .boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let k = 0; k < 4; k++) {
        await page.mouse.wheel(0, -350);
        await wait(150);
      }
      await wait(1200);
      const at = await look(page);
      const n = Number(at.a.id.slice(-3));
      await page.evaluate(
        async ([ids, delay]) => {
          const { useChatStore } = await import("/src/stores/chat-store.ts");
          let seen = 0;
          addEventListener(
            "wheel",
            () => {
              if (++seen === 3)
                setTimeout(() => {
                  for (const id of ids)
                    useChatStore
                      .getState()
                      .dispatch({ type: "DELETE_MESSAGE", id });
                }, delay);
            },
            { capture: true, passive: true },
          );
        },
        [count ? [hid(n - 14), hid(n - 15)] : [], [0, 4, 8, 16, 32][i % 5]],
      );
      await list(page, (l) => {
        window.__by = 0;
        const counted = (run) => {
          const from = l.scrollTop;
          run();
          window.__by += l.scrollTop - from;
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
            counted(() => prop.set.call(this, v));
          },
        });
        for (const name of ["scrollTo", "scrollBy"]) {
          const real = l[name];
          l[name] = function (...a) {
            counted(() => real.apply(this, a));
          };
        }
        window.__from = l.scrollTop;
      });
      for (let k = 0; k < 6; k++) {
        await page.mouse.wheel(0, -100);
        await wait(40);
      }
      await wait(1500);
      const own = await list(page, (l) =>
        Math.round(l.scrollTop - window.__from - window.__by),
      );
      await ctx.context.close();
      return own;
    };
    const want = await run(0, 0);
    const got = [];
    for (let i = 0; i < RUNS; i++)
      got.push(await run(i, 1).catch(() => "error"));
    const short = got.filter(
      (x) => typeof x !== "number" || Math.abs(x - want) >= 2,
    );
    console.log(
      `SPIN ${tag}: reader's scroll ${want}px over 6 steps; short in ${short.length}/${got.length}${short.length ? `, lost px [${short.map((x) => (typeof x === "number" ? x - want : x)).join(" ")}]` : ""}`,
    );
  }
  if (MODE === "fast") {
    const r = [];
    for (let i = 0; i < RUNS; i++) r.push(await guard(cases.fast(browser)));
    for (const pass of ["fresh", "again"]) {
      const range = (k) => {
        const v = r
          .map((x) => x[pass]?.[k])
          .filter((x) => typeof x === "number");
        return v.length ? `${Math.min(...v)}..${Math.max(...v)}` : "-";
      };
      console.log(
        `FAST ${tag} ${pass}: longest ${range("longest")}ms; p95 ${range("p95")}ms; frames>25ms ${range("over")} of ${range("n")}${r.find((x) => x.error) ? ` ERR ${r.find((x) => x.error).error}` : ""}`,
      );
    }
  }
  await browser.close();
}
