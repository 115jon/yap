import { AsyncLocalStorage } from "node:async_hooks";
import { vi } from "vitest";

export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((pass, fail) => {
    resolve = pass;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export type TabId = "first" | "second" | "third";
type Area = "local" | "session";
type Operation = "getItem" | "setItem" | "removeItem";
type Access = {
  tab: TabId;
  area: Area;
  operation: Operation;
  key: string;
  edge: "before" | "after";
};
type StorageDelivery = {
  target: TabId;
  key: string | null;
  oldValue: string | null;
  newValue: string | null;
};

/**
 * Modules are loaded sequentially with fresh caches. AsyncLocalStorage keeps
 * subsequent promise callbacks in the tab that started them. Reads of the
 * shared store are immediate; the tests decide when its events are delivered.
 */
export function installTwoTabs(options: { locks?: boolean } = {}) {
  const context = new AsyncLocalStorage<TabId>();
  const shared = new Map<string, string>();
  const sessions = {
    first: new Map<string, string>(),
    second: new Map<string, string>(),
    third: new Map<string, string>(),
  };
  const events = {
    first: new EventTarget(),
    second: new EventTarget(),
    third: new EventTarget(),
  };
  const deliveries: StorageDelivery[] = [];
  const accessLog: Access[] = [];
  const breakpoints: Array<{ match: Partial<Access>; pause: () => void }> = [];
  const lockTails = new Map<string, Promise<void>>();
  const current = (): TabId => context.getStore() ?? "first";
  const run = <T>(tab: TabId, work: () => T): T => context.run(tab, work);
  const data = (area: Area) =>
    area === "local" ? shared : sessions[current()];

  function access(
    area: Area,
    operation: Operation,
    key: string,
    edge: Access["edge"],
  ) {
    const entry = { tab: current(), area, operation, key, edge };
    accessLog.push(entry);
    const index = breakpoints.findIndex(({ match }) =>
      (Object.keys(match) as Array<keyof Access>).every(
        (field) => match[field] === entry[field],
      ),
    );
    if (index !== -1) breakpoints.splice(index, 1)[0]?.pause();
  }

  function queueDelivery(
    key: string | null,
    oldValue: string | null,
    newValue: string | null,
  ) {
    for (const target of ["first", "second", "third"] as const) {
      if (target !== current())
        deliveries.push({ target, key, oldValue, newValue });
    }
  }

  function storage(area: Area): Storage {
    return {
      get length() {
        return data(area).size;
      },
      key(index) {
        return [...data(area).keys()][index] ?? null;
      },
      getItem(key) {
        access(area, "getItem", key, "before");
        const value = data(area).get(key) ?? null;
        access(area, "getItem", key, "after");
        return value;
      },
      setItem(key, value) {
        access(area, "setItem", key, "before");
        const oldValue = data(area).get(key) ?? null;
        const newValue = String(value);
        data(area).set(key, newValue);
        if (area === "local" && oldValue !== newValue)
          queueDelivery(key, oldValue, newValue);
        access(area, "setItem", key, "after");
      },
      removeItem(key) {
        access(area, "removeItem", key, "before");
        const oldValue = data(area).get(key);
        if (data(area).delete(key) && area === "local")
          queueDelivery(key, oldValue ?? null, null);
        access(area, "removeItem", key, "after");
      },
      clear() {
        if (data(area).size && area === "local")
          queueDelivery(null, null, null);
        data(area).clear();
      },
    };
  }

  const localStorage = storage("local");
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("sessionStorage", storage("session"));

  const isolated = (type: string) =>
    type === "storage" || type.startsWith("yap:");
  const listen = window.addEventListener.bind(window);
  const unlisten = window.removeEventListener.bind(window);
  const dispatch = window.dispatchEvent.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(
    (type, listener, options) =>
      isolated(type)
        ? events[current()].addEventListener(type, listener, options)
        : listen(type, listener, options),
  );
  vi.spyOn(window, "removeEventListener").mockImplementation(
    (type, listener, options) =>
      isolated(type)
        ? events[current()].removeEventListener(type, listener, options)
        : unlisten(type, listener, options),
  );
  vi.spyOn(window, "dispatchEvent").mockImplementation((event) =>
    isolated(event.type)
      ? events[current()].dispatchEvent(event)
      : dispatch(event),
  );

  // Each lock name has an independent FIFO queue. Aborting a waiting request
  // rejects its waiter immediately but does not release the preceding owner.
  function request<T>(
    name: string,
    options: LockOptions,
    callback: (lock: Lock) => T | PromiseLike<T>,
  ): Promise<T> {
    const { signal } = options;
    const tab = current();
    const prior = lockTails.get(name) ?? Promise.resolve();
    const result = deferred<T>();
    const abort = () => result.reject(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    const tail = prior.then(async () => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) return;
      try {
        result.resolve(
          await run(tab, () => callback({ name, mode: "exclusive" })),
        );
      } catch (error) {
        result.reject(error);
      }
    });
    lockTails.set(name, tail);
    return result.promise;
  }
  const locks = { request };
  vi.spyOn(window, "navigator", "get").mockReturnValue(
    new Proxy(window.navigator, {
      get(target, key) {
        if (key === "locks") return options.locks === false ? undefined : locks;
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  );

  return {
    run,
    accessLog,
    pauseAt(match: Partial<Access>, pause: () => void) {
      breakpoints.push({ match, pause });
    },
    failNext(match: Omit<Access, "edge">) {
      breakpoints.push({
        match: { ...match, edge: "before" },
        pause: () => {
          throw new DOMException("Storage unavailable", "SecurityError");
        },
      });
    },
    holdLock(name: string) {
      const hold = deferred<void>();
      const release = lockTails.get(name) ?? Promise.resolve();
      lockTails.set(
        name,
        release.then(() => hold.promise),
      );
      return () => hold.resolve();
    },
    deliverStorage(tab: TabId) {
      const batch = deliveries.filter((event) => event.target === tab);
      for (const { key, oldValue, newValue } of batch) {
        const event = Object.assign(new Event("storage"), {
          key,
          oldValue,
          newValue,
          storageArea: localStorage,
        });
        run(tab, () => window.dispatchEvent(event));
      }
      for (const event of batch)
        deliveries.splice(deliveries.indexOf(event), 1);
    },
    async load<T>(tab: TabId, load: () => Promise<T>): Promise<T> {
      vi.resetModules();
      return run(tab, load);
    },
  };
}
