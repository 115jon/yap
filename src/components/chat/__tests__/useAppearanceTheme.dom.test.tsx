// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LOOK_GAP_MS, ThemeProvider } from "@/components/theme-provider";
import { themeBootScript } from "@/lib/theme-boot";
import { lookOf, type AppTheme } from "@/lib/theme-preferences";
import { useChatStore } from "@/stores/chat-store";
import { resetThemeWriteQueueForTests } from "@/stores/theme-write-queue";
import { useAppearanceTheme } from "../useAppearanceTheme";

const { apiPatch } = vi.hoisted(() => ({ apiPatch: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiPatch,
}));

const root = document.documentElement;
const shown = () =>
  `${root.dataset.themeFamily ?? "default"} ${root.className}`;
const session = { signal: new AbortController().signal };
const initialActions = useChatStore.getState().actions;

type Account = {
  theme_preference?: string | null;
  theme_family?: string | null;
  theme_mode?: string | null;
  theme_sync_enabled?: boolean;
};

function open(
  stored: Record<string, string>,
  account: Account,
  device: "light" | "dark" = "light",
) {
  vi.stubGlobal("matchMedia", () => ({
    matches: device === "dark",
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  for (const [key, value] of Object.entries(stored))
    localStorage.setItem(key, value);
  new Function(themeBootScript())();
  useChatStore.setState({
    user: { id: "me", username: "me", theme_sync_enabled: true, ...account },
    actions: {
      ...initialActions,
      getVerifiedBootstrapSession: () => session as never,
      loadCurrentUser: vi.fn(),
    },
  });
  return renderHook(() => useAppearanceTheme({ enableBootstrap: true }), {
    wrapper: ThemeProvider,
  }).result;
}

/** The private profile event, as the gateway hands it to the store. */
function event(account: Account & { updated_at?: string }) {
  act(() =>
    useChatStore.getState().dispatch({
      type: "UPDATE_MEMBER_PROFILE",
      userId: "me",
      theme_sync_enabled: true,
      ...account,
    }),
  );
}

/** A dark look as the server words it, saved at that millisecond. */
const dark = (family: "miku" | "spiderman", ms: number) => ({
  theme_preference: `${family}-dark`,
  theme_family: family,
  theme_mode: "dark",
  theme_sync_enabled: true,
  updated_at: `2026-12-30T01:00:00.${ms}Z`,
});

function storage(key: string, newValue: string) {
  localStorage.setItem(key, newValue);
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
  });
}

function clean() {
  cleanup();
  localStorage.clear();
  root.className = "";
  root.removeAttribute("style");
  root.removeAttribute("data-theme-family");
}
beforeEach(() => {
  clean();
  apiPatch.mockReset().mockResolvedValue({ user: {} });
  // Every change comes long after the last one: the wait has its own tests.
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
});
afterEach(() => {
  clean();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetThemeWriteQueueForTests();
  useChatStore.setState({ user: null, actions: initialActions });
  vi.unstubAllGlobals();
});

it("shows Miku light and writes nothing when the account says Miku, system and this device is light", () => {
  const result = open(
    { "yap-mode": "light", "yap-family": "default" },
    {
      theme_preference: "miku-dark",
      theme_family: "miku",
      theme_mode: "system",
    },
  );
  expect(shown()).toBe("miku light");
  expect(result.current.scheme).toBe("light");
  expect(localStorage.getItem("yap-mode")).toBe("system");
  expect(apiPatch).not.toHaveBeenCalled();
});

it.each([
  ["light", "default light"],
  ["dark", "default dark"],
  ["system", "default light"],
  ["miku-light", "miku light"],
  ["miku-dark", "miku dark"],
  ["spiderman-light", "spiderman light"],
  ["spiderman-dark", "spiderman dark"],
])(
  "an account that only stores %s looks the same and is not written",
  (id, look) => {
    const result = open({ theme: id }, { theme_preference: id });
    expect(shown()).toBe(look);
    expect(result.current.look).toEqual(lookOf(id as AppTheme));
    expect(apiPatch).not.toHaveBeenCalled();
  },
);

it.each([
  ["light", "sunhat light", "sunhat"],
  ["dark", "sunhat light", "sunhat"],
  ["light", "charge light", "charge"],
  ["dark", "charge light", "charge"],
  ["light", "ribbon light", "ribbon"],
  ["dark", "ribbon light", "ribbon"],
  ["light", "wizard light", "wizard"],
  ["dark", "wizard light", "wizard"],
  // What a web version without this theme does with it.
  ["light", "default light", "someday"],
  ["dark", "default light", "someday"],
] as const)(
  "on a %s device then a light one, an account in System shows %s for %s and is not written",
  (device, look, family) => {
    const account = {
      theme_preference: "system",
      theme_family: family,
      theme_mode: "system",
    };
    const stored = { "yap-mode": "system", "yap-family": family };
    open(stored, account, device);
    expect(shown()).toBe(look.replace("light", device));
    expect(apiPatch).not.toHaveBeenCalled();
  },
);

it("keeps this device's look, and the account's, for an id it does not know", () => {
  open({ theme: "miku-dark" }, { theme_preference: "someday" });
  expect(shown()).toBe("miku dark");
  expect(apiPatch).not.toHaveBeenCalled();
});

it("gives an account without a theme this device's, whole", async () => {
  open(
    { "yap-mode": "system", "yap-family": "miku" },
    { theme_preference: null },
    "dark",
  );
  await act(async () => {});
  expect(apiPatch.mock.calls.map((call) => call[1])).toEqual([
    {
      themePreference: "miku-dark",
      themeSyncEnabled: true,
      themeFamily: "miku",
      themeMode: "system",
    },
  ]);
});

it("a late answer to its own first save does not undo a newer choice", async () => {
  const answer = Promise.withResolvers<unknown>();
  apiPatch.mockReturnValueOnce(answer.promise);
  open({ "yap-mode": "light" }, { theme_preference: null });
  event(dark("spiderman", 200));
  expect(shown()).toBe("spiderman dark");
  await act(async () => answer.resolve({ user: dark("miku", 100) }));
  expect(shown()).toBe("spiderman dark");
  expect(useChatStore.getState().user?.theme_preference).toBe("spiderman-dark");
});

it("a newer choice after the answer to its own first save wins", async () => {
  apiPatch.mockResolvedValueOnce({ user: dark("spiderman", 100) });
  open({ "yap-mode": "light" }, { theme_preference: null });
  await act(async () => {});
  event(dark("miku", 200));
  expect(shown()).toBe("miku dark");
});

it("a pick sends the whole choice, and sync off clears all of it", async () => {
  const result = open({}, { theme_preference: "dark" });
  await act(async () =>
    result.current.setAppearanceTheme(lookOf("spiderman-light")),
  );
  expect(shown()).toBe("spiderman light");
  await act(async () => result.current.setThemeSyncEnabled(false));
  await act(async () => result.current.setAppearanceTheme(lookOf("miku-dark")));
  expect(shown()).toBe("miku dark");
  await act(async () => result.current.setThemeSyncEnabled(true));
  const sent = (
    themePreference: string | null,
    themeFamily: string | null,
    themeMode: string | null,
  ) => ({
    themePreference,
    themeSyncEnabled: themePreference !== null,
    themeFamily,
    themeMode,
  });
  expect(apiPatch.mock.calls.map((call) => call[1])).toEqual([
    sent("spiderman-light", "spiderman", "light"),
    sent(null, null, null),
    sent("miku-dark", "miku", "dark"),
  ]);
});

it.each([
  ["with the answer", { user: dark("miku", 100) }],
  ["with the next change of the record", {}],
])(
  "another device's newer pick during this one's write shows %s",
  async (_name, saved) => {
    const answer = Promise.withResolvers<unknown>();
    const result = open({ theme: "light" }, { theme_preference: "light" });
    apiPatch.mockReturnValueOnce(answer.promise);
    act(() => void result.current.setAppearanceTheme(lookOf("miku-dark")));
    event(dark("spiderman", 200));
    expect(shown()).toBe("miku dark");

    await act(async () => answer.resolve(saved));
    if (!("user" in saved))
      act(() =>
        useChatStore.getState().dispatch({
          type: "UPDATE_MEMBER_PROFILE",
          userId: "me",
          bio: "hi",
        }),
      );
    expect(shown()).toBe("spiderman dark");
    // This device's own, older event comes last.
    event(dark("miku", 100));
    expect(shown()).toBe("spiderman dark");
    expect(apiPatch).toHaveBeenCalledTimes(1);
  },
);

it("shows another device's newer pick that the answer already carries", async () => {
  const answer = Promise.withResolvers<unknown>();
  const result = open({ theme: "light" }, { theme_preference: "light" });
  apiPatch.mockReturnValueOnce(answer.promise);
  act(() => void result.current.setAppearanceTheme(lookOf("miku-dark")));
  event(dark("spiderman", 200));
  await act(async () => answer.resolve({ user: dark("spiderman", 200) }));
  expect(shown()).toBe("spiderman dark");
  expect(useChatStore.getState().user?.theme_family).toBe("spiderman");
});

/** Miku, then Spider-Man, with both writes open; the look after each step. */
async function quickPicks(
  steps: (answers: PromiseWithResolvers<unknown>[]) => (() => void)[],
) {
  const answers = [
    Promise.withResolvers<unknown>(),
    Promise.withResolvers<unknown>(),
  ];
  const result = open({ theme: "light" }, { theme_preference: "light" });
  for (const { promise } of answers) apiPatch.mockReturnValueOnce(promise);
  act(() => void result.current.setAppearanceTheme(lookOf("miku-dark")));
  act(() => void result.current.setAppearanceTheme(lookOf("spiderman-dark")));
  const looks: string[] = [];
  for (const step of steps(answers)) {
    await act(async () => step());
    looks.push(shown());
  }
  return looks;
}

it("keeps the second of two quick picks while the first one's event arrives", async () => {
  const looks = await quickPicks(([first, second]) => [
    () => first!.resolve({ user: dark("miku", 100) }),
    () => event(dark("miku", 100)),
    () => second!.resolve({ user: dark("spiderman", 200) }),
    () => event(dark("miku", 100)),
    () => event(dark("spiderman", 200)),
  ]);
  expect(looks).toEqual(looks.map(() => "spiderman dark"));
  expect(useChatStore.getState().user?.theme_family).toBe("spiderman");
});

it("ends on what the account kept when two quick picks were saved the other way round", async () => {
  const looks = await quickPicks(([first, second]) => [
    () => second!.resolve({ user: dark("spiderman", 100) }),
    () => event(dark("miku", 200)),
    () => first!.resolve({ user: dark("miku", 200) }),
  ]);
  expect(looks).toEqual(["spiderman dark", "spiderman dark", "miku dark"]);
});

it("goes back to the account's look when a pick is refused", async () => {
  const result = open({ theme: "dark" }, { theme_preference: "dark" });
  apiPatch.mockRejectedValueOnce(new Error("refused"));
  await act(async () =>
    result.current.setAppearanceTheme(lookOf("miku-light")),
  );
  expect(useChatStore.getState().actions.loadCurrentUser).toHaveBeenCalled();
  event({ theme_preference: "dark", theme_family: null, theme_mode: null });
  expect(shown()).toBe("default dark");
});

it.each([
  ["family first", ["yap-family", "yap-mode"]],
  ["mode first", ["yap-mode", "yap-family"]],
] as const)(
  "another tab's pick, %s, is not set back before the account's update arrives",
  (_name, keys) => {
    open({ theme: "light" }, { theme_preference: "light" });
    const next = {
      "yap-family": "miku",
      "yap-mode": "dark",
    };
    for (const key of keys) storage(key, next[key]);
    expect(shown()).toBe("miku dark");
    expect(localStorage.getItem("yap-family")).toBe("miku");
    expect(localStorage.getItem("yap-mode")).toBe("dark");
    event({
      theme_preference: "miku-dark",
      theme_family: "miku",
      theme_mode: "dark",
    });
    expect(shown()).toBe("miku dark");
    expect(apiPatch).not.toHaveBeenCalled();
  },
);

it("a pick in a tab of an earlier version arrives through the account, once", () => {
  open(
    { "yap-mode": "dark", "yap-family": "miku" },
    { theme_preference: "miku-dark", theme_family: "miku", theme_mode: "dark" },
  );
  const write = vi.spyOn(Storage.prototype, "setItem");
  const oldKeyWrites = () =>
    write.mock.calls.filter(([key]) => key === "theme").length;
  // That tab stores its own key and sends the preference alone, which clears
  // the other two on the server.
  storage("theme", "spiderman-light");
  expect(shown()).toBe("miku dark");
  event({
    theme_preference: "spiderman-light",
    theme_family: null,
    theme_mode: null,
  });
  expect(shown()).toBe("spiderman light");
  expect(oldKeyWrites()).toBe(1);
  expect(apiPatch).not.toHaveBeenCalled();
  write.mockRestore();
});

/** The hook with a clock that stands still until a test moves it. */
function openHeld(...args: Parameters<typeof open>) {
  vi.mocked(performance.now).mockRestore();
  vi.useFakeTimers();
  return open(...args);
}
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

/** Shows Miku light, with Miku and System chosen on a dark device. */
function heldSystem() {
  const result = openHeld(
    { "yap-mode": "dark", "yap-family": "default" },
    { theme_preference: null, theme_sync_enabled: false },
    "dark",
  );
  act(() => void result.current.setAppearanceTheme(lookOf("miku-light")));
  act(
    () =>
      void result.current.setAppearanceTheme({
        family: "miku",
        mode: "system",
      }),
  );
  expect(shown()).toBe("miku light");
  return result;
}

it.each([
  [
    "turning sync on",
    (result: ReturnType<typeof open>) =>
      void result.current.setThemeSyncEnabled(true),
  ],
  [
    "an account without a theme",
    () => event({ theme_preference: null, theme_sync_enabled: true }),
  ],
])(
  "%s inside the wait saves the device's scheme for System, not the page's",
  async (_name, save) => {
    const result = heldSystem();
    await act(async () => save(result));
    expect(apiPatch.mock.calls.map((call) => call[1])).toEqual([
      {
        themePreference: "miku-dark",
        themeSyncEnabled: true,
        themeFamily: "miku",
        themeMode: "system",
      },
    ]);
    await pass(LOOK_GAP_MS);
    expect(shown()).toBe("miku dark");
  },
);

it("sends each pick once and at once, whatever arrives inside the wait", async () => {
  const result = openHeld({ theme: "light" }, { theme_preference: "light" });
  apiPatch
    .mockResolvedValueOnce({ user: dark("miku", 100) })
    .mockResolvedValueOnce({ user: dark("spiderman", 200) });
  for (const id of ["miku-dark", "spiderman-dark"] as const)
    await act(async () => result.current.setAppearanceTheme(lookOf(id)));
  expect(apiPatch).toHaveBeenCalledTimes(2);
  expect(shown()).toBe("miku dark");
  // Its own two events, still inside the wait.
  event(dark("miku", 100));
  event(dark("spiderman", 200));
  expect(result.current.look).toEqual(lookOf("spiderman-dark"));
  await pass(LOOK_GAP_MS);
  expect(shown()).toBe("spiderman dark");
  await pass(5000);
  expect(apiPatch).toHaveBeenCalledTimes(2);
});

it("a second tab takes picks and account updates inside the wait and writes nothing", async () => {
  const result = openHeld({ theme: "light" }, { theme_preference: "light" });
  const write = vi.spyOn(Storage.prototype, "setItem");
  // The other tab's two quick picks, each followed by the account's update.
  for (const [family, ms] of [
    ["miku", 100],
    ["spiderman", 200],
  ] as const) {
    storage("yap-family", family);
    storage("yap-mode", "dark");
    event(dark(family, ms));
  }
  expect(result.current.look).toEqual(lookOf("spiderman-dark"));
  await pass(LOOK_GAP_MS);
  expect(shown()).toBe("spiderman dark");
  await pass(5000);
  // All of them the other tab's own: nothing goes back to it.
  expect(write.mock.calls.filter(([key]) => key.startsWith("yap-"))).toEqual([
    ["yap-family", "miku"],
    ["yap-mode", "dark"],
    ["yap-family", "spiderman"],
    ["yap-mode", "dark"],
  ]);
  expect(apiPatch).not.toHaveBeenCalled();
  write.mockRestore();
});
