import { describe, expect, it } from "vitest";
import { bootTimingEntry, type BootTimingState } from "../boot-timing";

function boot(restoredFromHibernation: boolean): BootTimingState {
  return { bootMs: 12.34, restoredFromHibernation, reported: false };
}

describe("bootTimingEntry", () => {
  it("labels the first upgrade after a hibernation restore first-since-wake", () => {
    expect(bootTimingEntry(boot(true))).toBe(
      'boot;dur=12.3;desc="first-since-wake"',
    );
  });

  it("labels the first upgrade of an object that started empty cold", () => {
    expect(bootTimingEntry(boot(false))).toBe('boot;dur=12.3;desc="cold"');
  });

  it("reports the restore once, then warm", () => {
    const state = boot(true);
    bootTimingEntry(state);
    expect(bootTimingEntry(state)).toBe('boot;dur=0;desc="warm"');
    expect(bootTimingEntry(state)).toBe('boot;dur=0;desc="warm"');
  });
});
