import { describe, expect, it } from "vitest";
import { MAX_PRELOAD_LINK_BYTES, preloadLinkHeader } from "../preload-link";

describe("preloadLinkHeader", () => {
  it("lists the stylesheet first, then each module in order", () => {
    expect(
      preloadLinkHeader({
        modules: ["/assets/chat-A.js", "/assets/store-B.js"],
        stylesheets: ["/assets/styles-C.css"],
      }),
    ).toBe(
      "</assets/styles-C.css>; rel=preload; as=style, " +
        "</assets/chat-A.js>; rel=modulepreload, " +
        "</assets/store-B.js>; rel=modulepreload",
    );
  });

  it("is undefined when there is nothing to preload", () => {
    expect(preloadLinkHeader({ modules: [] })).toBeUndefined();
  });

  it("lists a path once", () => {
    const value = preloadLinkHeader({
      modules: ["/assets/a.js", "/assets/a.js"],
    });
    expect(value).toBe("</assets/a.js>; rel=modulepreload");
  });

  it("skips paths that could break out of the link", () => {
    expect(
      preloadLinkHeader({
        modules: [
          "/assets/ok.js",
          "/assets/a>; rel=preload.js",
          "/assets/a,b.js",
          "https://elsewhere.test/x.js",
          "assets/relative.js",
        ],
      }),
    ).toBe("</assets/ok.js>; rel=modulepreload");
  });

  it("stops at the byte cap without cutting a link in half", () => {
    const modules = Array.from(
      { length: 400 },
      (_, i) => `/assets/chunk-${String(i).padStart(4, "0")}.js`,
    );
    const value = preloadLinkHeader({ modules })!;
    expect(value.length).toBeLessThanOrEqual(MAX_PRELOAD_LINK_BYTES);
    const links = value.split(", ");
    expect(links.length).toBeLessThan(modules.length);
    expect(links[0]).toBe("</assets/chunk-0000.js>; rel=modulepreload");
    expect(links.at(-1)).toMatch(
      /^<\/assets\/chunk-\d{4}\.js>; rel=modulepreload$/,
    );
  });
});
