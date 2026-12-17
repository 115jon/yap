// @vitest-environment jsdom

/**
 * Browsers before Safari 17.4, Chrome 116 and Firefox 124 have no
 * `AbortSignal.any`. Every request that ties a cancellation to the account
 * (lib/any-signal) must still go out there, and a cancellation must still
 * stop it. See docs/auth.md I4.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_no_any",
  getKovaAuthUrl: () => window.location.origin,
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform")>()),
  apiUrl: (path: string) => path,
}));
vi.mock("@/lib/image-compress", () => ({
  compressImageForUpload: async (file: File) => file,
}));

import { useMessageInput } from "@/components/chat/useMessageInput";
import { sendAsAccount } from "@/lib/account-request";
import { anySignal } from "@/lib/any-signal";
import { apiPost } from "@/lib/api-client";
import { accountSignal, resetAuthStateForTests } from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";

const native = Object.getOwnPropertyDescriptor(AbortSignal, "any");

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  Object.defineProperty(AbortSignal, "any", {
    value: undefined,
    configurable: true,
    writable: true,
  });
  expect(await acceptExplicitSignIn("tok_a", "user-a")).toBe(true);
});

afterEach(() => {
  if (native) Object.defineProperty(AbortSignal, "any", native);
  vi.unstubAllGlobals();
});

function path(input: RequestInfo | URL) {
  return String(input instanceof Request ? input.url : input);
}

/** A fetch that answers `path` at once and any other request never, until aborted. */
function stubFetch(answered: (url: string) => boolean) {
  const fetchMock = vi.fn<typeof fetch>((input, init) => {
    if (answered(path(input)))
      return Promise.resolve(
        Response.json({
          id: "m1",
          file_url: "/f",
          file_name: "note.txt",
          file_size: 4,
        }),
      );
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(init.signal!.reason),
      );
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

it("sends a message with a cancellation, and the cancellation still stops one", async () => {
  const fetchMock = stubFetch((url) => url.endsWith("/sent"));
  const cancel = new AbortController();

  await expect(
    apiPost(
      "/api/channels/c1/sent",
      { content: "hi" },
      { signal: cancel.signal },
    ),
  ).resolves.toMatchObject({ id: "m1" });

  const pending = apiPost(
    "/api/channels/c1/stuck",
    { content: "hi" },
    { signal: cancel.signal },
  );
  // Cancel once the request is on the wire.
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  cancel.abort(new DOMException("Cancelled", "AbortError"));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

it("uploads an attachment", async () => {
  const fetchMock = stubFetch((url) => url.endsWith("/messages/upload"));
  const hook = renderHook(() =>
    useMessageInput({ channelId: "c1", onSend: () => {}, onTyping: () => {} }),
  );
  const file = new File(["note"], "note.txt", { type: "text/plain" });

  await act(async () => {
    await hook.result.current.handleFileUpload([file]);
  });

  expect(
    fetchMock.mock.calls.filter(([input]) =>
      path(input).endsWith("/messages/upload"),
    ),
  ).toHaveLength(1);
});

/** The abort listeners on the account's signal, as added and removed. */
function trackAccountListeners() {
  const owner = accountSignal();
  const listening = new Set<unknown>();
  const add = owner.addEventListener.bind(owner);
  const remove = owner.removeEventListener.bind(owner);
  owner.addEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (!listener) return;
    if (type === "abort") listening.add(listener);
    add(type, listener, options);
  };
  owner.removeEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) => {
    if (!listener) return;
    if (type === "abort") listening.delete(listener);
    remove(type, listener, options);
  };
  return () => listening.size;
}

it("lets go of the account's signal once a request with a cancellation settles", async () => {
  stubFetch((url) => url.endsWith("/sent") || url.endsWith("/messages/upload"));
  const listening = trackAccountListeners();
  const cancel = new AbortController();

  await apiPost(
    "/api/channels/c1/sent",
    { content: "hi" },
    { signal: cancel.signal },
  );
  expect(listening()).toBe(0);

  await sendAsAccount(
    (_token, signal) => fetch("/api/sent", { signal }),
    () => new Error("signed out"),
    cancel.signal,
    5_000,
  );
  expect(listening()).toBe(0);

  const hook = renderHook(() =>
    useMessageInput({ channelId: "c1", onSend: () => {}, onTyping: () => {} }),
  );
  await act(async () => {
    await hook.result.current.handleFileUpload([
      new File(["note"], "note.txt", { type: "text/plain" }),
    ]);
  });
  expect(listening()).toBe(0);
});

it("follows whichever signal aborts first, with its reason", () => {
  const first = new AbortController();
  const second = new AbortController();
  const { signal: combined } = anySignal([first.signal, second.signal]);
  expect(combined.aborted).toBe(false);

  second.abort("second");
  expect(combined.aborted).toBe(true);
  expect(combined.reason).toBe("second");
  first.abort("first");
  expect(combined.reason).toBe("second");

  const done = new AbortController();
  done.abort("already");
  expect(
    anySignal([new AbortController().signal, done.signal]).signal.reason,
  ).toBe("already");
});
