import { describe, expect, it } from "vitest";
import {
  JOIN_LATENCY_SAMPLE_RATE,
  JOIN_LATENCY_STORAGE_KEY,
  shouldSampleJoinLatency,
} from "../join-latency-sampling";

const storageWith = (value: string | null) => ({
  getItem: (key: string) => (key === JOIN_LATENCY_STORAGE_KEY ? value : null),
});

describe("shouldSampleJoinLatency", () => {
  it("samples a join whose draw falls under the rate", () => {
    expect(
      shouldSampleJoinLatency({
        storage: storageWith(null),
        random: () => JOIN_LATENCY_SAMPLE_RATE - 0.001,
      }),
    ).toBe(true);
  });

  it("skips a join whose draw is at or over the rate", () => {
    for (const draw of [JOIN_LATENCY_SAMPLE_RATE, 0.5, 0.999]) {
      expect(
        shouldSampleJoinLatency({
          storage: storageWith(null),
          random: () => draw,
        }),
      ).toBe(false);
    }
  });

  it("samples every join when the flag is on, without drawing", () => {
    let drew = false;
    const sampled = shouldSampleJoinLatency({
      storage: storageWith("on"),
      random: () => {
        drew = true;
        return 0.99;
      },
    });
    expect(sampled).toBe(true);
    expect(drew).toBe(false);
  });

  it("ignores any other flag value", () => {
    expect(
      shouldSampleJoinLatency({
        storage: storageWith("off"),
        random: () => 0.99,
      }),
    ).toBe(false);
  });

  it("falls back to the random sample when storage throws", () => {
    const storage = {
      getItem: () => {
        throw new Error("blocked");
      },
    };
    expect(shouldSampleJoinLatency({ storage, random: () => 0.01 })).toBe(true);
    expect(shouldSampleJoinLatency({ storage, random: () => 0.9 })).toBe(false);
  });
});
