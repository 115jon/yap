// Lighthouse CI puppeteer script: signs the browser in before a /chat run.
//
// lighthouserc.cjs only loads this when LHCI_KOVA_SESSION_TOKEN is set. The
// token is never stored in the repo; pass it through the environment:
//
//   LHCI_KOVA_SESSION_TOKEN=<token> pnpm run perf
//
// How the web client reads a session (src/lib/auth-state.ts): the auth record
// in localStorage under `yap:auth`. The record written here names no account;
// the app checks whose it is with its first request, as it does for a record
// an earlier release stored unnamed.
//
// Known limit: /chat is guarded on the server by the session cookie, which a
// localStorage token cannot satisfy, so the document request redirects to
// /sign-in?redirect_url=/chat and the client bridge then returns to /chat.
// The first real run should confirm which page Lighthouse ends up scoring.

const TOKEN_ENV = "LHCI_KOVA_SESSION_TOKEN";

/** @param {string} pathname */
function isSignedInPath(pathname) {
  return pathname === "/chat" || pathname.startsWith("/chat/");
}

/**
 * @param {import("puppeteer-core").Browser} browser
 * @param {{ url: string }} context
 */
module.exports = async (browser, context) => {
  const token = process.env[TOKEN_ENV];
  if (!token) return;

  const { origin, pathname } = new URL(context.url);
  // Public pages are scored signed out.
  if (!isSignedInPath(pathname)) return;

  const record = JSON.stringify({
    rev: 1,
    nonce: "lhci",
    epoch: 1,
    state: "signed-in",
    token,
  });

  const page = await browser.newPage();
  try {
    // localStorage is per origin, so load any cheap public page of the app.
    await page.goto(`${origin}/activate`, { waitUntil: "domcontentloaded" });
    await page.evaluate(
      (key, value) => window.localStorage.setItem(key, value),
      "yap:auth",
      record,
    );
  } finally {
    await page.close();
  }
};
