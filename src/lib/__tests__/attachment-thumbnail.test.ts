import { describe, expect, it } from "vitest";

import {
  attachmentCacheKeyUrl,
  attachmentPreviewUrl,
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
