// `Link` response header for a page's critical assets.
//
// The HTML already lists a route's chunks as `<link rel="modulepreload">`
// (TanStack Start does that from its build manifest), but the browser only
// sees those once the HTML head arrives. A `Link` header on the response can
// be turned into an early hint by the edge, so the downloads start before
// the HTML does, and it is read ahead of the body when it is not.

/**
 * Most bytes the header may take. Response headers share a total limit with
 * cookies and the security headers, so a long chunk list is cut here (keeping
 * its order, which puts the route's own chunk first) instead of growing.
 */
export const MAX_PRELOAD_LINK_BYTES = 4096;

/** A same-origin path with nothing that could end a link or its params. */
const SAFE_PATH = /^\/[^\s<>,;"]+$/u;

type PreloadLinkInput = {
  /** Same-origin script chunk paths, most important first. */
  modules: readonly string[];
  /** Same-origin stylesheet paths, placed before the scripts. */
  stylesheets?: readonly string[];
  maxBytes?: number;
};

/** The header value, or undefined when there is nothing to preload. */
export function preloadLinkHeader({
  modules,
  stylesheets = [],
  maxBytes = MAX_PRELOAD_LINK_BYTES,
}: PreloadLinkInput): string | undefined {
  const entries = [
    ...stylesheets.map((path) => ({ path, params: "rel=preload; as=style" })),
    ...modules.map((path) => ({ path, params: "rel=modulepreload" })),
  ];
  const seen = new Set<string>();
  let value = "";
  for (const { path, params } of entries) {
    if (seen.has(path) || !SAFE_PATH.test(path)) continue;
    seen.add(path);
    const link = `<${path}>; ${params}`;
    const next = value ? `${value}, ${link}` : link;
    if (next.length > maxBytes) break;
    value = next;
  }
  return value || undefined;
}
