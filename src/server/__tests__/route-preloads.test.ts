import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";

// What the build manifest holds for the routes involved (see
// src/server/start-manifest.ts): the route chunk first, then what it imports.
vi.mock("../start-manifest", () => ({
  startManifestRoutes: () => ({
    __root__: { preloads: ["/assets/main-AAAA.js"] },
    "/": { preloads: ["/assets/index-BBBB.js"] },
    "/chat": {
      preloads: ["/assets/chat-CCCC.js", "/assets/chat-store-DDDD.js"],
    },
    "/chat/$": {
      preloads: [
        "/assets/ChatPageClient-EEEE.js",
        "/assets/chat-store-DDDD.js",
      ],
    },
    "/privacy": { preloads: ["/assets/privacy-FFFF.js"] },
  }),
}));

vi.mock("../../styles.css?url", () => ({ default: "/assets/styles-GGGG.css" }));

const { createRouter } = await import("@/router");
const { routePreloadHeaders } = await import("../route-preloads");

/** The headers the matched routes would put on the response. */
async function responseHeaders(url: string): Promise<Headers> {
  const router = createRouter();
  router.update({
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  await router.load();
  const headers = new Headers();
  for (const match of router.state.matches) {
    for (const [name, value] of Object.entries(match.headers ?? {})) {
      headers.set(name, value);
    }
  }
  return headers;
}

describe("route preload headers", () => {
  it("sends the chat route's chunks as modulepreload links", async () => {
    // The auth hand-off parameter lets the route load without a session.
    const link = (await responseHeaders("/chat/1/2?kova_auth_code=x")).get(
      "Link",
    );
    expect(link).toContain("</assets/main-AAAA.js>; rel=modulepreload");
    expect(link).toContain("</assets/chat-CCCC.js>; rel=modulepreload");
    expect(link).toContain("</assets/chat-store-DDDD.js>; rel=modulepreload");
    expect(link).toContain(
      "</assets/ChatPageClient-EEEE.js>; rel=modulepreload",
    );
    // The stylesheet is preloaded too, and a chunk is listed once.
    expect(link).toContain("</assets/styles-GGGG.css>; rel=preload; as=style");
    expect(link!.match(/chat-store-DDDD/g)).toHaveLength(1);
  });

  it("sends no Link header for the marketing and legal pages", async () => {
    expect((await responseHeaders("/")).get("Link")).toBeNull();
    expect((await responseHeaders("/privacy")).get("Link")).toBeNull();
  });

  it("sends nothing when the manifest has no chunks for the routes", async () => {
    expect(await routePreloadHeaders(["/not-in-the-manifest"])).toBeUndefined();
  });
});
