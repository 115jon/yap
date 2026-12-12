import { describe, expect, it } from "vitest";

import {
  parseR2ByteRangeHeader,
  resolveServedR2Range,
  toR2GetOptions,
} from "../r2-range";

describe("parseR2ByteRangeHeader (no object size needed)", () => {
  it("reads closed, open and suffix ranges", () => {
    expect(parseR2ByteRangeHeader("bytes=2-4").range).toEqual({
      offset: 2,
      length: 3,
    });
    expect(parseR2ByteRangeHeader("bytes=5-").range).toEqual({ offset: 5 });
    expect(parseR2ByteRangeHeader("bytes=-4").range).toEqual({ suffix: 4 });
  });

  it("flags what no object could satisfy", () => {
    for (const header of ["nope", "bytes=-0", "bytes=8-7", "bytes=-"]) {
      expect(parseR2ByteRangeHeader(header)).toMatchObject({
        requested: true,
        invalid: true,
      });
    }
    expect(parseR2ByteRangeHeader(null)).toEqual({
      requested: false,
      invalid: false,
    });
  });

  it("feeds bucket.get as one range option", () => {
    expect(toR2GetOptions(parseR2ByteRangeHeader("bytes=2-4").range)).toEqual({
      range: { offset: 2, length: 3 },
    });
    expect(toR2GetOptions(parseR2ByteRangeHeader("bytes=-4").range)).toEqual({
      range: { suffix: 4 },
    });
  });
});

describe("resolveServedR2Range", () => {
  it("trusts what R2 reports it served", () => {
    expect(
      resolveServedR2Range({ offset: 8, length: 4 }, { suffix: 4 }, 12),
    ).toEqual({ offset: 8, length: 4 });
  });

  it("resolves a suffix against the size when R2 reports no bounds", () => {
    expect(resolveServedR2Range(undefined, { suffix: 4 }, 12)).toEqual({
      offset: 8,
      length: 4,
    });
    expect(resolveServedR2Range(undefined, { suffix: 99 }, 12)).toEqual({
      offset: 0,
      length: 12,
    });
    expect(
      resolveServedR2Range({ suffix: 4 } as R2Range, { suffix: 4 }, 12),
    ).toEqual({ offset: 8, length: 4 });
  });

  it("resolves open and overlong ranges", () => {
    expect(resolveServedR2Range(undefined, { offset: 5 }, 12)).toEqual({
      offset: 5,
      length: 7,
    });
    expect(
      resolveServedR2Range(undefined, { offset: 0, length: 13 }, 12),
    ).toEqual({ offset: 0, length: 12 });
  });

  it("is null when nothing in the object matches", () => {
    expect(resolveServedR2Range(undefined, { offset: 12, length: 1 }, 12)).toBe(
      null,
    );
    expect(resolveServedR2Range(undefined, { suffix: 3 }, 0)).toBe(null);
    expect(resolveServedR2Range({ offset: 10, length: 5 }, undefined, 12)).toBe(
      null,
    );
  });
});
