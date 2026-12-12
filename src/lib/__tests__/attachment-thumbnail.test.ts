import { describe, expect, it } from "vitest";

import {
  attachmentCacheKeyUrl,
  attachmentPreviewUrl,
  isAnimatedPng,
  isThumbnailableType,
  snapThumbnailWidth,
  THUMBNAIL_WIDTHS,
  thumbnailFormat,
} from "../attachment-thumbnail";

describe("snapThumbnailWidth", () => {
  it("keeps an allowed width", () => {
    for (const width of THUMBNAIL_WIDTHS) {
      expect(snapThumbnailWidth(String(width))).toBe(width);
    }
  });

  it("rounds up to the next allowed width and caps at the largest", () => {
    expect(snapThumbnailWidth("1")).toBe(160);
    expect(snapThumbnailWidth("161")).toBe(320);
    expect(snapThumbnailWidth("500")).toBe(640);
    expect(snapThumbnailWidth("1000")).toBe(1280);
    expect(snapThumbnailWidth("99999")).toBe(1280);
    expect(snapThumbnailWidth(300.5)).toBe(320);
  });

  it("is null for anything that is not a positive number", () => {
    for (const value of [null, undefined, "", "abc", "0", "-5", "NaN"]) {
      expect(snapThumbnailWidth(value)).toBeNull();
    }
  });
});

describe("isThumbnailableType", () => {
  it("scales JPEG and PNG only", () => {
    expect(isThumbnailableType("image/jpeg")).toBe(true);
    expect(isThumbnailableType("IMAGE/PNG")).toBe(true);
    expect(isThumbnailableType("image/png; charset=binary")).toBe(true);
    for (const type of [
      "image/gif",
      "image/webp",
      "image/apng",
      "image/svg+xml",
      "video/mp4",
      "",
      null,
      undefined,
    ]) {
      expect(isThumbnailableType(type)).toBe(false);
    }
  });
});

describe("thumbnailFormat", () => {
  it("is WebP only for a client that accepts it", () => {
    expect(thumbnailFormat("image/avif,image/webp,*/*;q=0.8")).toBe("webp");
    expect(thumbnailFormat("image/webp")).toBe("webp");
    expect(thumbnailFormat("*/*")).toBe("source");
    expect(thumbnailFormat("image/png,image/jpeg")).toBe("source");
    expect(thumbnailFormat("image/webpx")).toBe("source");
    expect(thumbnailFormat(null)).toBe("source");
  });
});

describe("attachmentCacheKeyUrl", () => {
  const key = "attachments/chan-1/att-1/my photo (1).png";

  it("is made of the attachment key, so every reader shares one copy", () => {
    const url = new URL(attachmentCacheKeyUrl(key));
    expect(url.search).toBe("");
    expect(decodeURIComponent(url.pathname)).toBe(`/${key}`);
    expect(attachmentCacheKeyUrl(key)).toBe(attachmentCacheKeyUrl(key));
  });

  it("never carries a capability, a token or any other query", () => {
    const withCap = `${key}?cap=m1.abc.123.sig`;
    // The route passes the R2 key, never the request URL: a stray query in
    // the key would be encoded into the path, not into the query.
    expect(new URL(attachmentCacheKeyUrl(withCap)).search).toBe("");
  });

  it("tells a preview's width and format apart from the original", () => {
    const original = attachmentCacheKeyUrl(key);
    const small = attachmentCacheKeyUrl(key, { width: 320, format: "webp" });
    const large = attachmentCacheKeyUrl(key, { width: 1280, format: "webp" });
    const plain = attachmentCacheKeyUrl(key, { width: 320, format: "source" });
    expect(new Set([original, small, large, plain]).size).toBe(4);
    expect(new URL(small).search).toBe("?w=320&f=webp");
  });

  it("separates two attachments", () => {
    expect(attachmentCacheKeyUrl("attachments/c/a/x.png")).not.toBe(
      attachmentCacheKeyUrl("attachments/c/b/x.png"),
    );
  });
});

describe("attachmentPreviewUrl", () => {
  const url = "/api/attachments/c/a/photo.jpg";

  it("adds the snapped width to our JPEG and PNG attachments", () => {
    expect(attachmentPreviewUrl(url, "image/jpeg", 640)).toBe(`${url}?w=640`);
    expect(attachmentPreviewUrl(url, "image/png", 500)).toBe(`${url}?w=640`);
    expect(attachmentPreviewUrl(url, "image/png", 5000)).toBe(`${url}?w=1280`);
  });

  it("leaves everything else as it was", () => {
    expect(attachmentPreviewUrl(url, "image/gif", 640)).toBe(url);
    expect(attachmentPreviewUrl(url, "image/webp", 640)).toBe(url);
    expect(attachmentPreviewUrl(url, undefined, 640)).toBe(url);
    expect(attachmentPreviewUrl(url, "image/png", 0)).toBe(url);
    const external = "https://cdn.example/a.png";
    expect(attachmentPreviewUrl(external, "image/png", 640)).toBe(external);
    expect(attachmentPreviewUrl(`${url}?v=2`, "image/png", 640)).toBe(
      `${url}?v=2`,
    );
    expect(attachmentPreviewUrl("blob:abc", "image/png", 640)).toBe("blob:abc");
  });
});

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function chunk(type: string, data: number[]): number[] {
  const length = data.length;
  return [
    (length >>> 24) & 0xff,
    (length >>> 16) & 0xff,
    (length >>> 8) & 0xff,
    length & 0xff,
    ...[...type].map((character) => character.charCodeAt(0)),
    ...data,
    0,
    0,
    0,
    0, // checksum: not read
  ];
}

const IHDR = chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const ACTL = chunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0]);
const IDAT = chunk("IDAT", [1, 2, 3, 4]);
const IEND = chunk("IEND", []);

/** A PNG, split into reads of `step` bytes. */
function pngStream(bytes: number[], step = bytes.length || 1) {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(bytes.slice(offset, offset + step)));
      offset += step;
    },
  });
}

describe("isAnimatedPng", () => {
  const still = [...PNG_SIGNATURE, ...IHDR, ...IDAT, ...IEND];
  const animated = [...PNG_SIGNATURE, ...IHDR, ...ACTL, ...IDAT, ...IEND];

  it("is true for a PNG with an acTL chunk before its image data", async () => {
    expect(await isAnimatedPng(pngStream(animated))).toBe(true);
  });

  it("is false for a plain PNG", async () => {
    expect(await isAnimatedPng(pngStream(still))).toBe(false);
  });

  it("gives the same answer when the bytes arrive a few at a time", async () => {
    expect(await isAnimatedPng(pngStream(animated, 3))).toBe(true);
    expect(await isAnimatedPng(pngStream(still, 3))).toBe(false);
  });

  it("looks past other chunks that come before acTL", async () => {
    const profile = chunk("iCCP", new Array<number>(5000).fill(7));
    const bytes = [...PNG_SIGNATURE, ...IHDR, ...profile, ...ACTL, ...IDAT];
    expect(await isAnimatedPng(pngStream(bytes, 700))).toBe(true);
  });

  it("does not read an acTL that follows the image data", async () => {
    const bytes = [...PNG_SIGNATURE, ...IHDR, ...IDAT, ...ACTL, ...IEND];
    expect(await isAnimatedPng(pngStream(bytes))).toBe(false);
  });

  it("is false for bytes that are not a PNG, or are cut short", async () => {
    expect(await isAnimatedPng(pngStream([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBe(
      false,
    );
    expect(await isAnimatedPng(pngStream([]))).toBe(false);
    expect(await isAnimatedPng(pngStream(animated.slice(0, 20)))).toBe(false);
  });

  it("reports a PNG whose image data is not reached in the first megabyte as animated, so it is not flattened", async () => {
    const huge = chunk("iCCP", new Array<number>(2 * 1024 * 1024).fill(0));
    const bytes = [...PNG_SIGNATURE, ...IHDR, ...huge, ...IDAT];
    expect(await isAnimatedPng(pngStream(bytes, 64 * 1024))).toBe(true);
  });
});
