import appCss from "../styles.css?url";
import { preloadLinkHeader } from "./preload-link";

// Response headers that preload the chunks of the routes a request matched.
// A route opts in with `headers: ({ matches }) => routePreloadHeaders(...)`.
//
// The chunk lists are the ones TanStack Start's build manifest keeps per
// route and renders as `<link rel="modulepreload">` in the HTML: the route's
// own chunk and the chunks it imports statically, never its `import()`ed
// ones. This reuses them rather than walking the bundle a second time.

const cache = new Map<string, Promise<Record<string, string> | undefined>>();

async function build(
  routeIds: readonly string[],
): Promise<Record<string, string> | undefined> {
  const { startManifestRoutes } = await import("./start-manifest");
  const routes = startManifestRoutes();
  const modules = routeIds.flatMap((id) => routes[id]?.preloads ?? []);
  const link = preloadLinkHeader({ modules, stylesheets: [appCss] });
  return link && modules.length > 0 ? { Link: link } : undefined;
}

/**
 * The `Link` header for the matched routes, from the chunks the build
 * manifest lists for them. Nothing in the browser and nothing in dev, where
 * the manifest is empty.
 */
export function routePreloadHeaders(
  routeIds: readonly string[],
): Promise<Record<string, string> | undefined> {
  // Dead code in the client build, so the manifest never reaches it.
  if (!import.meta.env.SSR) return Promise.resolve(undefined);
  const key = routeIds.join("\0");
  let headers = cache.get(key);
  if (!headers) {
    // A header is an optimization: a failure leaves it off and is retried.
    headers = build(routeIds).catch(() => {
      cache.delete(key);
      return undefined;
    });
    cache.set(key, headers);
  }
  return headers;
}
