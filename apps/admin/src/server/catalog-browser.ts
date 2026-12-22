import { launch, type BrowserWorker } from "@cloudflare/puppeteer";
import {
  CatalogValidationError,
  MAX_INGEST_BODY_BYTES,
  YAPPER_CATALOG_URL,
} from "@/lib/collectibles-catalog";

const SHOP = "https://yapper.shop/?page=catalog";
const TIMEOUT_MS = 60_000;
const RETRY_KEY = "admin:catalog:retry-until";

export interface CatalogEnv {
  CATALOG_BROWSER: BrowserWorker;
  CACHE: KVNamespace;
}

export async function retryDelay(cache: KVNamespace) {
  const until = Number(await cache.get(RETRY_KEY));
  return Number.isFinite(until) ? Math.max(0, until - Date.now()) : 0;
}

async function rememberRetry(cache: KVNamespace, value: string) {
  const now = Date.now();
  const requested = /^\d+$/.test(value)
    ? now + Number(value) * 1000
    : Date.parse(value);
  const until = Math.min(requested, now + 48 * 3_600_000);
  if (!Number.isFinite(until) || until <= now) return;
  await cache.put(RETRY_KEY, String(until), {
    expirationTtl: Math.max(60, Math.ceil((until - now) / 1000)),
  });
}

/** Read the page's own catalog GET in a fresh, signed-out browser. */
export async function browserCatalog(
  env: CatalogEnv,
  knownEtag: string | null,
) {
  const browser = await launch(env.CATALOG_BROWSER, {
    guardrails: {
      allowedDomains: [
        "yapper.shop",
        "api.yapper.dev",
        "cdn.yapper.shop",
        "unpkg.com",
      ],
    },
  });
  try {
    const page = await browser.newPage();
    const [catalog, document] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === YAPPER_CATALOG_URL &&
          response.request().method() === "GET",
        { timeout: TIMEOUT_MS },
      ),
      page
        .goto(SHOP, { waitUntil: "domcontentloaded", timeout: TIMEOUT_MS })
        .then(async (doc) => {
          if (doc && !doc.ok()) {
            const retry = doc.headers()["retry-after"];
            if (retry) await rememberRetry(env.CACHE, retry);
            throw new Error(
              `Shop page returned ${doc.status()} ${doc.statusText()}`,
            );
          }
          return doc;
        }),
    ]);
    if (
      !document?.ok() ||
      new URL(page.url()).origin !== "https://yapper.shop"
    ) {
      throw new Error("The shop did not open its catalog page");
    }
    const status = catalog.status();
    const headers = catalog.headers();
    if (status !== 200) {
      if ((status === 403 || status === 429) && headers["retry-after"]) {
        await rememberRetry(env.CACHE, headers["retry-after"]);
      }
      throw new Error(
        `Yapper catalog fetch failed with ${status} ${catalog.statusText()}`,
      );
    }
    const etag = headers.etag;
    if (etag && etag === knownEtag) {
      return new Response(null, { status: 304, headers: { etag } });
    }
    if (Number(headers["content-length"]) > MAX_INGEST_BODY_BYTES) {
      throw new CatalogValidationError("Catalog response is too large");
    }
    const body = await catalog.content();
    if (body.byteLength > MAX_INGEST_BODY_BYTES) {
      throw new CatalogValidationError("Catalog response is too large");
    }
    return new Response(body.slice(), { headers: etag ? { etag } : undefined });
  } finally {
    await browser.close();
  }
}
