import { describe, expect, it } from "vitest";
import {
  formatUpgradeForward,
  parseUpgradeForward,
  roomLogLabel,
  UpgradeStopwatch,
} from "../connect-timing";

describe("the Worker's hand-off header", () => {
  it("round-trips what the Worker measured", () => {
    const header = formatUpgradeForward({
      verifyMs: 12.345,
      sentAt: 1_765_000_000_000,
      isolate: "cold",
    });
    expect(header).toBe("verify=12.3;sent=1765000000000;isolate=cold");
    expect(parseUpgradeForward(header)).toEqual({
      verifyMs: 12.3,
      sentAt: 1_765_000_000_000,
      isolate: "cold",
    });
  });

  it.each([
    null,
    "",
    "verify=1",
    "verify=-1;sent=1;isolate=warm",
    "verify=1e9;sent=1;isolate=warm",
    "verify=abc;sent=1;isolate=warm",
    "verify=1;sent=abc;isolate=warm",
    "verify=1;sent=1;isolate=lukewarm",
  ])("ignores %j", (value) => {
    expect(parseUpgradeForward(value)).toBeNull();
  });
});

describe("UpgradeStopwatch", () => {
  it("reports the Worker's numbers and the object's own", () => {
    const stopwatch = new UpgradeStopwatch();
    stopwatch.admitted();
    const timing = stopwatch.timing(
      { verifyMs: 4.2, sentAt: Date.now() - 30, isolate: "warm" },
      { label: "first-since-wake", ms: 7.77 },
    );

    expect(timing).toMatchObject({
      verify_ms: 4.2,
      worker_isolate: "warm",
      boot: "first-since-wake",
      boot_ms: 7.8,
    });
    expect(timing.transit_ms).toBeGreaterThanOrEqual(29);
    expect(timing.transit_ms).toBeLessThan(5_000);
    expect(timing.admit_ms).toBeGreaterThanOrEqual(0);
    expect(timing.accept_ms).toBeGreaterThanOrEqual(timing.admit_ms ?? 0);
  });

  it("leaves out what it was not told, and a transit that is not a duration", () => {
    const stopwatch = new UpgradeStopwatch();
    // A Worker clock ahead of the object's: negative, so not reported.
    const timing = stopwatch.timing({
      verifyMs: 1,
      sentAt: Date.now() + 60_000,
      isolate: "cold",
    });
    expect(timing).not.toHaveProperty("transit_ms");
    expect(timing).not.toHaveProperty("boot");
    expect(timing).not.toHaveProperty("admit_ms");
    expect(stopwatch.timing(null)).not.toHaveProperty("verify_ms");
  });
});

describe("roomLogLabel", () => {
  it("names the kind of room, never the room", () => {
    expect(roomLogLabel("dm-call-user-aaaa-user-bbbb")).toBe("dm-call");
    expect(roomLogLabel("global-gateway")).toBe("gateway");
    expect(roomLogLabel("c1")).toBe("channel");
    expect(roomLogLabel("0b8f3c52-61c8-4d0e-9a9d-7b1d5f4d2a10")).toBe(
      "channel",
    );
  });
});
