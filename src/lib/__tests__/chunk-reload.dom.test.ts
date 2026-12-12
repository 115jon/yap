// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { installChunkReloadGuard } from "../chunk-reload";

function fakeWindow(storage: Storage | "blocked" = new MemoryStorage()) {
  const target = new EventTarget();
  const reload = vi.fn();
  const win = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    location: { reload } as unknown as Location,
    get sessionStorage(): Storage {
      if (storage === "blocked")
        throw new DOMException("blocked", "SecurityError");
      return storage;
    },
  };
  const fire = () => {
    const event = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  return { win, reload, fire };
}

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}

describe("installChunkReloadGuard", () => {
  it("reloads and prevents the default on the first error", () => {
    const { win, reload, fire } = fakeWindow();
    installChunkReloadGuard(win, "build-a");
    const event = fire();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("does not reload a second time for the same build", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { win, reload, fire } = fakeWindow();
    installChunkReloadGuard(win, "build-a");
    fire();
    const second = fire();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(second.defaultPrevented).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("reloads again for a different build id", () => {
    const storage = new MemoryStorage();
    const first = fakeWindow(storage);
    installChunkReloadGuard(first.win, "build-a");
    first.fire();
    const next = fakeWindow(storage);
    installChunkReloadGuard(next.win, "build-b");
    next.fire();
    expect(first.reload).toHaveBeenCalledTimes(1);
    expect(next.reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload when sessionStorage throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { win, reload, fire } = fakeWindow("blocked");
    installChunkReloadGuard(win, "build-a");
    const event = fire();
    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    warn.mockRestore();
  });
});
