import { describe, expect, it } from "vitest";

import {
  COMPRESS_MAX_SIDE,
  COMPRESS_MIN_BYTES,
  compressImageForUpload,
  fitWithin,
  isAnimatedPng,
  isCompressibleImage,
  renamedFor,
} from "../image-compress";

function pngWithChunks(chunks: Array<[string, number]>): Uint8Array {
  const bytes: number[] = [137, 80, 78, 71, 13, 10, 26, 10];
  for (const [type, length] of chunks) {
    bytes.push(
      (length >>> 24) & 255,
      (length >>> 16) & 255,
      (length >>> 8) & 255,
      length & 255,
      ...[...type].map((c) => c.charCodeAt(0)),
      ...new Array(length + 4).fill(0),
    );
  }
  return Uint8Array.from(bytes);
}

describe("isCompressibleImage", () => {
  it("takes a JPEG or PNG over 2 MB", () => {
    expect(
      isCompressibleImage({ type: "image/jpeg", size: COMPRESS_MIN_BYTES + 1 }),
    ).toBe(true);
    expect(
      isCompressibleImage({ type: "image/png", size: COMPRESS_MIN_BYTES + 1 }),
    ).toBe(true);
  });

  it("leaves small pictures, GIFs, WebP and video alone", () => {
    expect(
      isCompressibleImage({ type: "image/jpeg", size: COMPRESS_MIN_BYTES }),
    ).toBe(false);
    for (const type of ["image/gif", "image/webp", "video/mp4", ""]) {
      expect(isCompressibleImage({ type, size: 50 * 1024 * 1024 })).toBe(false);
    }
  });
});

describe("fitWithin", () => {
  it("scales the long side down to the cap, keeping the ratio", () => {
    expect(fitWithin(5120, 2560)).toEqual({ width: 2560, height: 1280 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 1920, height: 2560 });
  });

  it("never scales up", () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(COMPRESS_MAX_SIDE, 10)).toEqual({
      width: COMPRESS_MAX_SIDE,
      height: 10,
    });
  });

  it("keeps a thin picture one pixel thick", () => {
    expect(fitWithin(20_000, 1)).toEqual({ width: 2560, height: 1 });
  });
});

describe("isAnimatedPng", () => {
  it("finds acTL before the image data", () => {
    expect(
      isAnimatedPng(
        pngWithChunks([
          ["IHDR", 13],
          ["acTL", 8],
          ["IDAT", 4],
        ]),
      ),
    ).toBe(true);
  });

  it("is false for a still PNG and for bytes that are not a PNG", () => {
    expect(
      isAnimatedPng(
        pngWithChunks([
          ["IHDR", 13],
          ["IDAT", 4],
          ["acTL", 8],
        ]),
      ),
    ).toBe(false);
    expect(isAnimatedPng(new Uint8Array([1, 2, 3]))).toBe(false);
  });
});

describe("renamedFor", () => {
  it("swaps the extension for the new type's", () => {
    expect(renamedFor("shot.png", "image/webp")).toBe("shot.webp");
    expect(renamedFor("IMG_1.JPEG", "image/jpeg")).toBe("IMG_1.jpg");
    expect(renamedFor("a.b.png", "image/webp")).toBe("a.b.webp");
    expect(renamedFor("noext", "image/jpeg")).toBe("noext.jpg");
  });
});

describe("compressImageForUpload", () => {
  it("returns a file it does not handle as it is", async () => {
    const gif = new File([new Uint8Array(COMPRESS_MIN_BYTES + 10)], "a.gif", {
      type: "image/gif",
    });
    expect(await compressImageForUpload(gif)).toBe(gif);

    const small = new File([new Uint8Array(1000)], "a.png", {
      type: "image/png",
    });
    expect(await compressImageForUpload(small)).toBe(small);
  });

  it("returns the original when the browser cannot decode it", async () => {
    const broken = new File(
      [new Uint8Array(COMPRESS_MIN_BYTES + 10)],
      "a.jpg",
      {
        type: "image/jpeg",
      },
    );
    expect(await compressImageForUpload(broken)).toBe(broken);
  });
});
