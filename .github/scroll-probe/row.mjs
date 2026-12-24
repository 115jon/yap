// Browser row for the wheel change: what a reader's input does to a glide, and to a list at rest, main beside it.
// usage: node row.mjs <engine> <into> <input,input,...>   into: jump|newest|measure-end|measure-top|seq
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
const { chromium, firefox } = createRequire(import.meta.url)("playwright-core");
const [ENGINE, INTO] = [process.argv[2], process.argv[3]];
const INPUTS = process.argv[4].split(",");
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

// Before the app loads: what reaches the list's own scroll methods, and when a smooth scroll is asked.
const early = () => {
  const P = Element.prototype;
  window.__s = () => document.querySelector("[data-message-scroller]");
  window.__writes = [];
  for (const name of ["scrollTo", "scrollBy"]) {
    const real = P[name];
    P[name] = function (...a) {
      if (window.__armed && this === window.__s()) {
        const now = this.scrollTop;
        const top = name === "scrollBy" ? now + a[0]?.top : a[0]?.top;
        // Who wrote: list-hold's wrapper is always the first caller; a second one of it is the change's
        // scrollBy made from virtua's scrollTo.
        const calls = new Error().stack
          .split("\n")
          .filter((l) => /:\d+:\d+/.test(l))
          .slice(1, 3)
          .map((l) => /list-hold/.test(l));
        const who = calls[0] && calls[1] ? "remade " : "";
        window.__writes.push({
          name: who + name,
          top,
          from: now,
          how: a[0]?.behavior,
          frame: window.__r?.f.length,
        });
        if (a[0]?.behavior === "smooth" && !window.__glide) {
          window.__glide = { t: performance.now(), from: now, to: top };
          // The input is sent once the glide is at speed: Chromium's starts slowly.
          const asked = performance.now();
          let last = now;
          const tick = () => {
            const pace = Math.abs(this.scrollTop - last);
            const past = performance.now() - asked;
            last = this.scrollTop;
            if ((past >= 100 && pace >= 180) || past > 1500) window.__go();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }
      }
      return real.apply(this, a);
    };
  }
};

/** Sample every frame: time, scrollTop and where each row is. */
const begin = (page) =>
  page.evaluate(() => {
    const s = window.__s();
    const r = (window.__r = { f: [] });
    window.__armed = true;
    window.__sample = () => {
      const base = s.getBoundingClientRect().top;
      const rows = {};
      for (const el of s.querySelectorAll('[id^="message-"]'))
        rows[el.id] = el.getBoundingClientRect().top - base;
      return [performance.now(), s.scrollTop, rows];
    };
    const tick = () => {
      r.f.push(window.__sample());
      if (r.f.length < 900) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

// Added after the app's own listeners, so those have run by ours. Reads nothing of a wheel event before
// `deltaMode`: Firefox gives lines only to the listener that asks for the mode first.
const listen = (page, type) =>
  page.evaluate((type) => {
    const s = window.__s();
    const r = window.__r;
    const mark = window.__writes.length;
    const at = type === "keydown" ? window : s;
    at.addEventListener(
      type,
      (event) => {
        const mode = event.deltaMode;
        r.n = r.f.length;
        r.input = window.__sample();
        r.mark = mark;
        r.heard = `${event.type} ${mode ?? ""} ${event.deltaY ?? event.key ?? ""}`;
        r.handler = window.__writes
          .slice(mark)
          .map((w) => `${w.name} ${Math.round(w.top - w.from)} ${w.how}`);
      },
      { capture: true, passive: true, once: true },
    );
  }, type);

const xdo = (...a) => execFileSync("xdotool", a, { timeout: 5000 });
const move = (origin, p) =>
  xdo(
    "mousemove",
    String(Math.round(origin[0] + p.x)),
    String(Math.round(origin[1] + p.y)),
  );
const eventOf = (input) =>
  input.startsWith("key-")
    ? "keydown"
    : input.startsWith("touch-")
      ? "touchstart"
      : input.startsWith("x-") || input.startsWith("pw-")
        ? "wheel"
        : "pointerdown";
/** Down is +1: the way an input moves the list. A press on the content moves nothing. */
const wayOf = (input) =>
  input === "click" ? 0 : /-(down|bottom)$/.test(input) ? 1 : -1;

// x-: a notch of the X server's wheel. pw-: Playwright's, counted in pixels. key-: a real PageUp/PageDown.
// bar-: a press on the scrollbar's track near that end. touch-: a finger, through CDP (Chromium only).
const act = async (c, input, at) => {
  const way = wayOf(input);
  if (input.startsWith("pw-")) return c.page.mouse.wheel(0, 100 * way);
  if (input.startsWith("x-")) return xdo("click", way > 0 ? "5" : "4");
  if (input.startsWith("key-")) return xdo("key", way > 0 ? "Next" : "Prior");
  if (input.startsWith("touch-")) {
    const touch = (type, dy) =>
      c.cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints:
          type === "touchEnd"
            ? []
            : [{ x: Math.round(at.x), y: Math.round(at.y) + dy }],
      });
    await touch("touchStart", 0);
    for (let k = 1; k <= 10; k++) {
      await touch("touchMove", -20 * way * k);
      await wait(16);
    }
    // Lifted at rest, so that nothing is thrown.
    await wait(150);
    return touch("touchEnd", 0);
  }
  return xdo("click", "1");
};

// How far the reader was moved between two samples, by the rows both show: a correction that moves no row
// counts nothing. Down is positive.
const step = (a, b) => {
  const d = Object.keys(a[2])
    .filter((id) => id in b[2])
    .map((id) => a[2][id] - b[2][id])
    .sort((x, y) => x - y);
  return d.length ? d[Math.floor(d.length / 2)] : b[1] - a[1];
};
// Where rows are being measured, those in view grow too and push the ones under them: only the row at the
// top of the view tells what the reader was moved.
const topStep = (a, b) => {
  const ids = Object.keys(a[2]).filter((id) => id in b[2]);
  const above = ids.filter((id) => a[2][id] <= 1);
  if (!above.length) return step(a, b);
  const id = above.reduce((x, y) => (a[2][x] > a[2][y] ? x : y));
  return a[2][id] - b[2][id];
};
const sum = (a) => a.reduce((x, y) => x + y, 0);
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const fromEnd = (page) =>
  list(page, (s) => Math.round(s.scrollHeight - s.scrollTop - s.clientHeight));

/** The list, loaded and quiet. */
const setUp = async (browser, input) => {
  let go;
  const there = new Promise((r) => (go = r));
  const before = async (page) => {
    await page.exposeFunction("__go", () => go(true));
    await page.addInitScript(early);
  };
  const c = await open(browser, PORT, 900, 700, {
    before,
    touch: input.startsWith("touch-"),
  });
  if (ENGINE === "chromium") c.cdp = await c.context.newCDPSession(c.page);
  c.there = there;
  // No older page lands in the middle of a run.
  const { net } = c;
  net.hold = true;
  return c;
};
/** Where the pointer goes for an input, in the page and on the screen. */
const places = async (page, input) => {
  const box = await page
    .locator("[data-message-scroller]")
    .first()
    .boundingBox();
  const bar = await list(page, (s) => ({
    left: s.clientLeft,
    width: s.clientWidth,
    all: s.offsetWidth,
    height: s.clientHeight,
  }));
  const barWidth = bar.all - bar.width - bar.left * 2;
  const origin = await page.evaluate(() => [
    window.mozInnerScreenX ?? window.screenX + (outerWidth - innerWidth) / 2,
    window.mozInnerScreenY ?? window.screenY + (outerHeight - innerHeight),
  ]);
  const at = input.startsWith("bar-")
    ? {
        x: box.x + bar.left + bar.width + barWidth / 2,
        y: box.y + bar.height * (input === "bar-top" ? 0.05 : 0.97),
      }
    : input === "click"
      ? { x: box.x + bar.width - 40, y: box.y + box.height / 2 }
      : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  return { at, origin, barWidth };
};
// Keys scroll the list only with the focus on it, not in the message box.
const focusList = (page) =>
  list(page, (s) => {
    s.tabIndex = -1;
    s.focus({ preventScroll: true });
  });
const aim = async (page, input, at, origin) => {
  if (input.startsWith("key-")) await focusList(page);
  if (input.startsWith("pw-")) await page.mouse.move(at.x, at.y);
  move(origin, at);
  await wait(300);
};

/**
 * One input, at rest or into a glide. into: "jump" (a reply quote's jump, upward), "newest" (the smooth
 * scroll to the end, downward; no control of the app asks for it smoothly, so the list's handle is called),
 * "still" (at rest at the end, or mid-list for an input that goes down).
 */
const one = async (browser, { input, into, run, rest }) => {
  const c = await setUp(browser, input);
  const { page, context } = c;
  try {
    await store(page, reply(150, 104, "Jump here please"));
    await wait(900);
    const way = wayOf(input);
    const wheelAt = input.startsWith("x-") || input.startsWith("pw-");
    if (into === "newest") {
      for (let k = 0; k < 3; k++) await wheel(page, -3000, 300);
      await wait(600);
    } else if (into === "still") {
      if (way > 0 || input === "click")
        for (let k = 0; k < 4; k++) await wheel(page, -300, 200);
      await wait(700);
    } else if (wheelAt && run % 2) await wheel(page, -100, 900);
    const { at, origin, barWidth } = await places(page, input);
    if (input.startsWith("bar-") && barWidth < 4)
      return { void: `no scrollbar to press (${barWidth} px wide)` };
    await aim(page, input, at, origin);
    await begin(page);
    if (into !== "still") {
      if (into === "jump")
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
      else await page.evaluate(() => window.__handle.scrollToBottom("smooth"));
      if (!(await Promise.race([c.there, wait(4000)])))
        return { void: "no glide" };
    }
    await listen(page, eventOf(input));
    if (into === "still") await wait(100);
    const sent = await page.evaluate(() => performance.now());
    await act(c, input, at);
    await wait(2600);
    const r = await page.evaluate(() => ({
      ...window.__r,
      glide: window.__glide,
    }));
    const off =
      into === "newest"
        ? await fromEnd(page)
        : (await centred(page, hid(104))).off;
    return judge(r, sent, off, { input, into, rest });
  } finally {
    await context.close();
  }
};

/**
 * A stale glide frame and a lost turn. The input can be told of a frame behind: the glide's next step is
 * then drawn after it, in the glide's direction and at the glide's pace. Those leading frames (at most 3)
 * are `late`; `turn` is everything after them. A lost turn is a `turn` near nothing that stays.
 * An eased turn never steps further in a frame than it does at rest (`rest`), so a leading step well past
 * that is the glide's. Playwright's wheel is one step: Firefox applies it right after the page's listeners,
 * so no glide frame can be left over. Chromium applies it before them, together with the glide's own step:
 * `fit` tells the two apart by the glide's pace, and `clear` says by how many px.
 */
const judge = (r, sent, off, { input, into, rest = 0, by = step }) => {
  const early = ENGINE === "chromium" && input.startsWith("pw-");
  let n = r.n ?? r.f.findIndex((f) => f[0] >= sent);
  // At rest the last frame before the wheel was sent; in a glide two frames before it was heard.
  if (early) n = into === "still" ? r.f.findIndex((f) => f[0] >= sent) : n - 1;
  if (n < 4) n = 4;
  const from = early ? r.f[n - 1] : (r.input ?? r.f[n - 1]);
  const seq = [from, ...r.f.slice(n)];
  const steps = seq.slice(1).map((f, i) => by(seq[i], f));
  const glide = into === "still" ? null : r.glide;
  const dir = glide ? Math.sign(glide.to - glide.from) : 0;
  const before = [step(r.f[n - 3], r.f[n - 2]), step(r.f[n - 2], r.f[n - 1])];
  const pace = glide ? Math.max(...before.map(Math.abs)) : 0;
  const left = glide ? Math.abs(r.f[n - 1][1] - glide.to) : null;
  if (glide && input !== "click") {
    if (left < 600)
      return { void: `only ${Math.round(left)} px of glide left` };
    if (pace < 80)
      return { void: `glide too slow to tell (${pace} px a frame)` };
  }
  let cut = 0;
  if (glide && !input.startsWith("pw-"))
    for (let i = 0; i < 3 && i < steps.length; i++)
      if (steps[i] * dir >= Math.max(60, 2.5 * rest)) cut = i + 1;
  const total = sum(steps);
  return {
    early: early && Boolean(glide),
    before,
    heard: r.heard ?? "not heard",
    handler: r.handler ?? [],
    late: Math.round(sum(steps.slice(0, cut))),
    lateFrames: cut,
    turn: Math.round(sum(steps.slice(cut))),
    total: Math.round(total),
    peak: Math.max(...steps.slice(cut).map(Math.abs)),
    stayed: steps.slice(-90).every((d) => Math.abs(d) <= 1),
    off,
    pace: Math.round(pace),
    left: left === null ? null : Math.round(left),
    path: [...(glide ? r.f.slice(n - 4, n - 1) : []), ...seq.slice(0, 16)]
      .map((f, i) => (glide && i === 3 ? "> " : "") + Math.round(f[1]))
      .join(" "),
  };
};
// Up to 3 more glide steps, each changing as the last two did, with the turn or without it.
const fit = (r, want) => {
  const [a, b] = r.before;
  let best = [1e9, 0];
  let other = [1e9, 0];
  let glide = 0;
  for (let k = 0; k <= 3; k++) {
    if (k) glide += b + k * (b - a);
    const whole = Math.abs(r.total - glide - want);
    const lost = Math.abs(r.total - glide);
    if (whole < best[0]) best = [whole, k];
    if (lost < other[0]) other = [lost, k];
  }
  r.clear = `whole off by ${Math.round(best[0])} at ${best[1]}, lost off by ${Math.round(other[0])} at ${other[1]}`;
  if (Math.abs(best[0] - other[0]) < 25) return "UNSURE";
  return best[0] < other[0] ? "WHOLE" : "LOST";
};

const near = (got, want) => Math.abs(got - want) <= 0.15 * Math.abs(want);
const verdict = (r, { input, into }, want) => {
  const arrived = typeof r.off === "number" && Math.abs(r.off) <= 60;
  if (input === "click") return arrived ? "ARRIVED" : "SHORT";
  const gliding = into === "jump" || into === "newest";
  // One turn added to the glide's end leaves the list one turn from its target.
  if (gliding && typeof r.off === "number" && Math.abs(r.off) <= 200)
    return "RAN ON";
  if (gliding && Math.abs(r.late) > 3 * r.pace + 1) return "GLIDE WENT ON";
  const lost = (got) => Math.abs(got) < 0.15 * Math.abs(want);
  if (r.early) return fit(r, want);
  if (near(r.turn, want)) return "WHOLE";
  if (lost(r.turn)) return "LOST";
  return `${Math.round((100 * r.turn) / want)} %`;
};
const passes = (r, v) => r.stayed && (v === "WHOLE" || v === "ARRIVED");

/**
 * A turn while rows above are measured. "measure-end": a row wholly above the view grows by 316 px and the
 * reader turns up. "measure-top": the list is put 120 px from the top of what is loaded, its rows
 * unmeasured, and the reader turns down. Size reports arrive RO ms late, so the correction falls around
 * the turn; `delay` moves the turn across it.
 */
const measured = async (browser, { input, into, run }) => {
  process.env.RO = "100";
  const c = await setUp(browser, input);
  const { page, context } = c;
  const delay = 50 + 10 * (run % 8);
  try {
    await wait(900);
    const { at, origin } = await places(page, input);
    await aim(page, input, at, origin);
    await begin(page);
    const ready = await page.evaluate((into) => {
      window.__slow = true;
      const s = window.__s();
      if (into === "measure-top") {
        s.scrollTop = 120;
        return true;
      }
      const top = s.getBoundingClientRect().top;
      const above = [...s.querySelectorAll('[id^="message-"]')]
        .filter((el) => el.getBoundingClientRect().bottom < top)
        .at(-1);
      if (above) above.style.paddingBottom = "316px";
      return Boolean(above);
    }, into);
    if (!ready) return { void: "no row rendered above the view" };
    await wait(delay);
    await listen(page, eventOf(input));
    const sent = await page.evaluate(() => performance.now());
    await act(c, input, at);
    await wait(2600);
    const r = await page.evaluate(() => window.__r);
    const res = judge(r, sent, null, { input, into: "still", by: topStep });
    // Whether virtua wrote a position or a distance while the reader was at it.
    res.wrote = await page.evaluate(
      (n) =>
        window.__writes
          .filter((w) => w.frame >= n - 2)
          .map(
            (w) =>
              `${w.name} ${Math.round(w.top - w.from)} at frame ${w.frame - n}`,
          ),
      r.n ?? 0,
    );
    res.delay = delay;
    return res;
  } finally {
    delete process.env.RO;
    await context.close();
  }
};

/** Turn after turn at rest: every position, for main and the change to be compared line by line. */
const sequence = async (browser, kind, start) => {
  const up = `${kind}-up`;
  const c = await setUp(browser, up);
  const { page, context } = c;
  try {
    await wait(900);
    // Every row measured once, so that both builds start from the same sizes.
    for (let k = 0; k < 8; k++) await wheel(page, -600, 150);
    for (let k = 0; k < 12; k++) await wheel(page, 900, 150);
    if (start === "middle")
      for (let k = 0; k < 6; k++) await wheel(page, -300, 200);
    await wait(900);
    const { at, origin } = await places(page, up);
    await aim(page, up, at, origin);
    const seen = [];
    for (const input of [
      ...Array(8).fill(up),
      ...Array(8).fill(`${kind}-down`),
    ]) {
      await act(c, input, at);
      await wait(700);
      seen.push(
        await list(page, (s) => {
          const top = s.getBoundingClientRect().top;
          const row = [...s.querySelectorAll('[id^="message-"]')].find(
            (el) => el.getBoundingClientRect().bottom > top,
          );
          return `${s.scrollTop.toFixed(1)}:${row.id.slice(8)}:${(row.getBoundingClientRect().top - top).toFixed(1)}`;
        }),
      );
    }
    return seen.join(" ");
  } finally {
    await context.close();
  }
};

const browser = await (ENGINE === "firefox" ? firefox : chromium).launch({
  headless: false,
  ...(ENGINE === "firefox"
    ? {
        firefoxUserPrefs: {
          "media.volume_scale": "0.0",
          // A scrollbar with a track, and a press on it that pages, as on a desktop with a mouse.
          "widget.gtk.overlay-scrollbars.enabled": false,
          "ui.useOverlayScrollbars": 0,
          "ui.scrollToClick": 0,
        },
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
const tried = async (f) => {
  for (let t = 0; ; t++) {
    const r = await f().catch((e) => ({
      void: `ERROR ${String(e.message).split("\n")[0].slice(0, 120)}`,
    }));
    if (!r.void || t === 2) return r;
  }
};
const show = (r) =>
  r.void
    ? `VOID ${r.void}`
    : `late ${r.late} px in ${r.lateFrames}, then ${r.turn} px, ${r.stayed ? "stayed" : "STILL MOVING"}, off ${r.off}, ${r.heard}, handler wrote [${r.handler.join("; ")}], left ${r.left} at ${r.pace} a frame${r.clear ? `, ${r.clear}` : ""}${r.wrote ? `, delay ${r.delay}, wrote [${r.wrote.join("; ")}]` : ""} | ${r.path}`;

for (const input of INPUTS) {
  if (INTO === "seq") {
    for (const start of ["end", "middle"])
      console.log(
        `SEQ ${SIDE} ${ENGINE} ${input} ${start}: ${await sequence(browser, input, start).catch((e) => `ERROR ${e.message.split("\n")[0]}`)}`,
      );
    continue;
  }
  // What the input moves a list at rest: one notch, one page, one gesture.
  let want = null;
  let rest = 0;
  if (input !== "click") {
    const moved = [];
    for (let k = 0; k < 3; k++) {
      const r = await tried(() =>
        one(browser, { input, into: "still", run: k }),
      );
      console.log(`  still ${SIDE} ${ENGINE} ${input}: ${show(r)}`);
      if (!r.void) moved.push(r);
    }
    want = moved.length ? median(moved.map((r) => r.turn)) : NaN;
    rest = moved.length ? median(moved.map((r) => r.peak)) : 0;
    console.log(
      `WANT ${SIDE} ${ENGINE} ${input}: ${want} px, at most ${Math.round(rest)} a frame`,
    );
    if (!(Math.abs(want) >= 20)) {
      console.log(
        `CELL ${SIDE} ${ENGINE} ${INTO} ${input}: VOID, no move at rest`,
      );
      continue;
    }
  }
  const seen = [];
  // The turn has to fall into one frame of the correction: more runs, 10 ms apart.
  const runs = INTO.startsWith("measure-") ? 2 * RUNS : RUNS;
  for (let k = 0; k < runs; k++) {
    const cell = { input, into: INTO, run: k, rest };
    const f = INTO.startsWith("measure-") ? measured : one;
    const r = await tried(() => f(browser, cell));
    if (r.void) {
      console.log(`  run ${SIDE} ${ENGINE} ${INTO} ${input}: ${show(r)}`);
      continue;
    }
    const v = verdict(r, cell, want);
    seen.push({ v, pass: passes(r, v), wrote: r.wrote });
    console.log(
      `  run ${SIDE} ${ENGINE} ${INTO} ${input}: ${v} ${passes(r, v) ? "PASS" : "FAIL"}, ${show(r)}`,
    );
  }
  // For every lost turn: what was written from two frames before it was heard to two frames after.
  if (INTO.startsWith("measure-"))
    for (const { wrote } of seen.filter((s) => s.v === "LOST"))
      console.log(
        `LOSTBY ${SIDE} ${ENGINE} ${INTO} ${input}: ${
          wrote
            .filter((w) => Number(w.split(" ").at(-1)) <= 2)
            .map((w) => w.replace(/ -?\d+ at frame/, " at frame"))
            .join(", ") || "NEITHER"
        }`,
      );
  const of = (v) => seen.filter((s) => s.v === v).length;
  console.log(
    `CELL ${SIDE} ${ENGINE} ${INTO} ${input}: pass ${seen.filter((s) => s.pass).length}/${seen.length} of ${runs}, ran on ${of("RAN ON")}, lost ${of("LOST")}, short ${of("SHORT")} [${seen.map((s) => s.v).join(", ")}]`,
  );
}
await browser.close();
