import { describe, expect, it } from "vitest";
import {
  bootServerTiming,
  readBoot,
  type BootTimingState,
} from "../boot-timing";

function boot(restoredFromHibernation: boolean): BootTimingState {
  return { bootMs: 12.34, restoredFromHibernation, reported: false };
}

describe("bootServerTiming", () => {
  it("labels the first upgrade after a hibernation restore first-since-wake", () => {
    expect(bootServerTiming(readBoot(boot(true)))).toBe(
      'doBoot;dur=12.3;desc="first-since-wake"',
    );
  });

  it("labels the first upgrade of an object that started empty cold", () => {
    expect(bootServerTiming(readBoot(boot(false)))).toBe(
      'doBoot;dur=12.3;desc="cold"',
    );
  });

  it("reports the restore once, then warm", () => {
    const state = boot(true);
    readBoot(state);
    expect(bootServerTiming(readBoot(state))).toBe('doBoot;dur=0;desc="warm"');
    expect(readBoot(state)).toEqual({ label: "warm", ms: 0 });
  });
});
