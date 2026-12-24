/* oxlint-disable no-unused-vars, no-useless-escape, prefer-const */
// What stops a running glide, and does the reader's own turn survive it? Browser measurement, no change to the chat files.
// usage: node stop.mjs <engine> <page> <input,input,...>   engine: chromium | firefox, page: app | plain
// Inputs: w1a w1w w3a w3w (one or three wheel turns, against or with the glide), pda puw (PageDown against, PageUp
// with it), fa fw (a finger), t1a t1w (a touchpad's turn). The wheel is a real one of the X server, for that is the one browsers animate; Playwright's
// counts as a touchpad's. So a window on a virtual screen, and one run at a time.
// Variants: none, V1 a relative step there and back in the input's handler, V3 an absolute one. V2, a relative one a
// frame later, lost the turn in Chromium and is not run any more. The page's own wrapper of the list is gone past.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
const { chromium, firefox } = createRequire(import.meta.url)("playwright-core");
const [ENGINE, PAGE, INPUTS] = [
  process.argv[2],
  process.argv[3],
  process.argv[4].split(","),
];
const PORT = Number(process.env.PORT || 5241);
const PAR = 1;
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
      await route.fulfill({ response, body: ends });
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
// In the page before anything else: the browser's own writes, and when the list's smooth one is made.
const early = () => {
  const P = Element.prototype;
  const own = { by: P.scrollBy, to: P.scrollTo };
  window.__own = own;
  window.__s = () => document.querySelector("[data-message-scroller]");
  for (const name of ["scrollTo", "scrollBy", "scroll"]) {
    const real = P[name];
    P[name] = function (...a) {
      if (
        a[0]?.behavior === "smooth" &&
        this === window.__s() &&
        window.__armed &&
        !window.__glide
      ) {
        const now = this.scrollTop;
        window.__glide = {
          t: performance.now(),
          from: now,
          to: name === "scrollBy" ? now + a[0].top : a[0].top,
        };
        setTimeout(() => window.__go(), window.__after);
      }
      return real.apply(this, a);
    };
  }
};
const arm = (page, variant, kind, after) =>
  page.evaluate(
    ([variant, kind, after]) => {
      const s = window.__s();
      const { by: B, to: T } = window.__own;
      const by = (top) => B.call(s, { top, behavior: "instant" });
      const to = (top) => T.call(s, { top, behavior: "instant" });
      const relative = () => {
        const d = s.scrollTop < 1 ? 1 : -1;
        by(d);
        by(-d);
      };
      const absolute = () => {
        const top = s.scrollTop;
        to(top < 1 ? top + 1 : top - 1);
        to(top);
      };
      const r = (window.__r = { f: [], events: 0 });
      window.__armed = true;
      window.__after = after;
      let row = null;
      const y = () =>
        row?.isConnected ? row.getBoundingClientRect().top : null;
      const tick = () => {
        r.f.push([performance.now(), s.scrollTop, row ? y() : undefined]);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      s.addEventListener("scroll", () => r.at && r.events++);
      const type = { w: "wheel", t: "wheel", p: "keydown", f: "touchstart" }[
        kind
      ];
      (type === "keydown" ? window : s).addEventListener(
        type,
        (event) => {
          r.delta = `${event.type} ${event.deltaMode ?? ""} ${event.deltaY ?? ""}`;
          const box = s.getBoundingClientRect();
          const mid = box.top + box.height / 2;
          let near = Infinity;
          for (const el of s.querySelectorAll('[id^="message-"]')) {
            const e = el.getBoundingClientRect();
            const d = Math.abs(e.top + e.height / 2 - mid);
            if (d < near) [near, row] = [d, el];
          }
          r.at = performance.now();
          r.n = r.f.length;
          r.top = s.scrollTop;
          r.y = y();
          if (variant === "V1") relative();
          if (variant === "V3") absolute();
          if (variant === "V2") requestAnimationFrame(relative);
          r.then = s.scrollTop;
        },
        { capture: true, passive: true, once: true },
      );
      if (type === "keydown") {
        s.focus();
        if (document.activeElement !== s) {
          s.tabIndex = -1;
          s.focus();
        }
      }
    },
    [variant, kind, after],
  );
const xdo = (...a) => execFileSync("xdotool", a, { timeout: 5000 });
const act = async (page, input) => {
  const kind = input[0];
  const down = input.endsWith("a");
  if (kind === "w")
    return xdo(
      "click",
      "--repeat",
      input[1],
      "--delay",
      "60",
      down ? "5" : "4",
    );
  // What a touchpad sends: distances in pixels, not animated by the browser.
  if (kind === "t") {
    await page.mouse.move(page.__at.x, page.__at.y);
    return page.mouse.wheel(0, down ? 100 : -100);
  }
  if (kind === "p") return page.keyboard.press(down ? "PageDown" : "PageUp");
  // A finger drawn 150 px in ten steps, at rest before it is lifted. The list follows it.
  const cdp = page.__cdp;
  const at = (type, y) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x: page.__at.x, y }],
    });
  let y = page.__at.y;
  await at("touchStart", y);
  for (let k = 0; k < 10; k++) {
    await wait(16);
    y += down ? -15 : 15;
    await at("touchMove", y);
  }
  for (let k = 0; k < 6; k++) {
    await wait(25);
    await at("touchMove", y + (k % 2));
  }
  return at("touchEnd");
};
const PLAIN = `<!doctype html><body style="margin:0"><div data-message-scroller tabindex="0" style="height:600px;overflow-y:auto;overflow-anchor:none"><div style="height:20000px;background:repeating-linear-gradient(#fff 0 40px,#bbb 40px 80px)"></div></div>`;
const one = async (browser, { input, variant, place, after }) => {
  let c;
  let go;
  const there = new Promise((r) => (go = r));
  const before = async (page) => {
    await page.exposeFunction("__go", () => go(true));
    await page.addInitScript(early);
  };
  const touch = input[0] === "f";
  if (PAGE === "plain") {
    const context = await browser.newContext({
      viewport: null,
      hasTouch: touch,
    });
    const page = await context.newPage();
    await before(page);
    await page.route(/\/plain$/, (r) =>
      r.fulfill({ contentType: "text/html", body: PLAIN }),
    );
    await page.goto(`http://127.0.0.1:${PORT}/plain`);
    await page.evaluate(() => (window.__s().scrollTop = 15000));
    c = { context, page };
  } else {
    c = await open(browser, PORT, 900, 700, { touch, before });
    await store(c.page, reply(150, 104, "Jump here please"));
    await wait(900);
    if (place === "above") await wheel(c.page, -100, 900);
    if (place === "still")
      for (let k = 0; k < 4; k++)
        await wheel(c.page, -300, k === 3 ? 900 : 200);
  }
  const { page, context } = c;
  const box = await page
    .locator("[data-message-scroller]")
    .first()
    .boundingBox();
  page.__at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const origin = await page.evaluate(() => [
    window.mozInnerScreenX ?? window.screenX + (outerWidth - innerWidth) / 2,
    window.mozInnerScreenY ?? window.screenY + (outerHeight - innerHeight),
  ]);
  xdo(
    "mousemove",
    String(Math.round(origin[0] + page.__at.x)),
    String(Math.round(origin[1] + page.__at.y)),
  );
  if (touch) page.__cdp = await context.newCDPSession(page);
  await wait(300);
  await arm(page, variant, input[0], after);
  if (place !== "still") {
    if (PAGE === "plain")
      await page.evaluate(() =>
        window.__s().scrollTo({ top: 1000, behavior: "smooth" }),
      );
    else {
      const quote = await page
        .locator("#message-h-150")
        .getByText("Jump here please")
        .elementHandle();
      await page.evaluate(
        (q) =>
          q.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              composed: true,
            }),
          ),
        quote,
      );
    }
    if (!(await Promise.race([there, wait(4000)]))) {
      await context.close();
      return { void: "no glide" };
    }
  }
  await act(page, input);
  await wait(2600);
  const r = await page.evaluate(() => ({
    ...window.__r,
    glide: window.__glide,
  }));
  const off = PAGE === "plain" ? null : (await centred(page, hid(104))).off;
  await context.close();
  if (!r.at) return { void: "no input heard" };
  const last = r.f.at(-1);
  const top = (k) => r.f[Math.max(0, k)][1];
  const rest = last[1];
  // The last frame that moved, and how many did after the input.
  const moves = r.f
    .slice(r.n)
    .filter(
      (f, k) => Math.abs(f[1] - (k ? r.f[r.n + k - 1][1] : r.then)) > 0.4,
    );
  const arrived =
    PAGE === "plain"
      ? Math.abs(rest - 1000) < 400
      : off !== "gone" && Math.abs(off) <= 60;
  const left = r.glide ? Math.abs(r.top - r.glide.to) : null;
  return {
    void:
      place !== "still" && left < 450
        ? `only ${Math.round(left)} px of the glide left`
        : null,
    after: r.glide ? Math.round(r.at - r.glide.t) : null,
    step: Math.round(top(r.n - 1) - top(r.n - 2)),
    prev: Math.round(top(r.n - 1)),
    top: Math.round(r.top),
    then: Math.round(r.then),
    rest: Math.round(rest),
    // The way of the row that was in the middle: the rows' own growth does not count in it.
    row:
      PAGE === "plain"
        ? null
        : last[2] == null || r.y == null
          ? "gone"
          : Math.round(r.y - last[2]),
    arrived,
    moves: moves.length,
    ms: moves.length ? Math.round(moves.at(-1)[0] - r.at) : 0,
    delta: r.delta,
    events: r.events,
    path: r.f
      .slice(r.n, r.n + 14)
      .map((f) => Math.round(f[1]))
      .join(" "),
    off,
  };
};
const median = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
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
          // As on a screen of high density: the list scrolls on the compositor.
          ...(ENGINE === "chromium-gpu"
            ? ["--enable-prefer-compositing-to-lcd-text"]
            : []),
        ],
      }),
});
console.log(`BROWSER ${ENGINE} ${browser.version()} ${PAGE}`);
const run = async (cells) => {
  const out = [];
  for (let k = 0; k < cells.length; k += PAR)
    out.push(
      ...(await Promise.all(
        cells.slice(k, k + PAR).map(async (cell) => {
          for (let t = 0; ; t++) {
            const r = await one(browser, cell).catch((e) => ({
              void: `ERROR ${String(e.message).split("\n")[0].slice(0, 120)}`,
            }));
            if (!r.void || t === 2) return { ...cell, ...r, tries: t + 1 };
          }
        }),
      )),
    );
  return out;
};
const line = (r) =>
  r.void && r.top === undefined
    ? `  run ${ENGINE} ${PAGE} ${r.input} ${r.after0} ${r.variant} ${r.place}: VOID ${r.void}`
    : `  run ${ENGINE} ${PAGE} ${r.input} ${r.after0} ${r.variant} ${r.place}: ${r.void ? `VOID ${r.void}, ` : ""}input ${r.after} ms in, step ${r.step}, before ${r.prev}, heard at ${r.top}, after the halt ${r.then}, rest ${r.rest}, row ${r.row}, ${r.moves} frames moved, last ${r.ms} ms after, ${r.events} scroll events, ${r.delta}, target off ${r.off}${r.verdict ? ` => ${r.verdict}` : ""} | ${r.path}`;
for (const input of INPUTS) {
  // What the input moves on a list at rest.
  const still = await run(
    (PAGE === "plain" ? ["none", "V1", "V3"] : ["none"]).flatMap((variant) =>
      Array.from({ length: 3 }, () => ({
        input,
        variant,
        place: "still",
        after: 0,
        after0: "still",
      })),
    ),
  );
  for (const r of still) console.log(line(r));
  const base = still.filter((r) => r.variant === "none" && !r.void);
  // How much of it is in the list's first reading already.
  const early = base.length ? median(base.map((r) => r.top - r.prev)) : 0;
  const whole = base.length ? median(base.map((r) => r.rest - r.prev)) : NaN;
  console.log(
    `WHOLE ${ENGINE} ${PAGE} ${input}: ${whole} px, in ${base.map((r) => `${r.moves} frames ${r.ms} ms`).join(", ")}`,
  );
  for (const after of [100, 300])
    for (const variant of ["none", "V1", "V3"]) {
      const rs = await run(
        Array.from({ length: RUNS }, (_, k) => ({
          input,
          variant,
          after,
          after0: after,
          place: PAGE === "plain" ? "plain" : k % 2 ? "above" : "end",
        })),
      );
      for (const r of rs) {
        if (r.void) continue;
        const way = r.row === null || r.row === "gone" ? r.rest - r.top : r.row;
        r.part = (way + early) / whole;
        r.verdict = r.arrived
          ? "RAN ON"
          : `stopped, ${r.part > 0.85 && r.part < 1.15 ? "WHOLE turn" : Math.abs(r.part) < 0.15 ? "turn LOST" : `${Math.round(100 * r.part)} % of the turn`}`;
      }
      for (const r of rs) console.log(line(r));
      const ok = rs.filter((r) => !r.void);
      const n = (f) => ok.filter(f).length;
      console.log(
        `CELL ${ENGINE} ${PAGE} ${input} ${after} ${variant}: n ${ok.length}, ran on ${n((r) => r.arrived)}, whole ${n((r) => r.verdict.includes("WHOLE"))}, lost ${n((r) => r.verdict.includes("LOST"))}, part ${n((r) => r.verdict.includes("%"))} [${ok
          .filter((r) => !r.arrived)
          .map((r) => Math.round(100 * r.part))
          .join(" ")}]`,
      );
    }
}
await browser.close();
