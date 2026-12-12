// The build's route manifest, as TanStack Start embeds it in the Worker: per
// route id, the client chunks the route's HTML already preloads. Only the
// Worker build has it (the plugin answers with an empty module elsewhere), so
// callers import this file behind `import.meta.env.SSR`.

import { tsrStartManifest } from "tanstack-start-manifest:v";

export type RouteManifestEntry = { preloads?: readonly string[] };

export function startManifestRoutes(): Readonly<
  Record<string, RouteManifestEntry>
> {
  return tsrStartManifest().routes;
}
