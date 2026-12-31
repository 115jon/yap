// @vitest-environment jsdom

import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { AdminAuditEntry } from "../../shared/admin-api";
import { AdminApiError, type AdminTransport } from "../admin-data";
import { AdminNowContext } from "../admin-format";
import { ConsoleProviders } from "../app";
import { describeChange } from "../AuditSection";
import { FIXTURE_ADMIN_ID, FIXTURE_NOW, fixtureTransport } from "../fixtures";
import { createConsoleRouter } from "../router";
import { ConsoleShell } from "../shell";

// What the console says about closed connections, also with a server that is
// older or newer than itself.

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("min-width"),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Opens an account and confirms `action`; the server answers `answer`.
 * Returns how often the account has been read.
 */
async function confirm(action: string, label: string, answer: unknown) {
  const user = userEvent.setup();
  const base = fixtureTransport(null);
  let reads = 0;
  const transport: AdminTransport = {
    ...base,
    get: <T,>(path: string) => {
      if (path === "/api/users/u-ada") reads += 1;
      return base.get<T>(path);
    },
    send: <T,>() =>
      answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer as T),
  };
  render(
    <ConsoleShell>
      <AdminNowContext.Provider value={FIXTURE_NOW}>
        <ConsoleProviders
          client={
            new QueryClient({
              defaultOptions: {
                queries: { retry: false, refetchOnWindowFocus: false },
              },
            })
          }
          transport={transport}
          session={{ adminId: FIXTURE_ADMIN_ID }}
        >
          <RouterProvider
            router={createConsoleRouter(
              createMemoryHistory({ initialEntries: ["/people/u-ada"] }),
            )}
          />
        </ConsoleProviders>
      </AdminNowContext.Provider>
    </ConsoleShell>,
  );
  // Enabled once the account's connections are read.
  const open = await screen.findByRole<HTMLButtonElement>("button", {
    name: action,
  });
  await expect.poll(() => open.disabled).toBe(false);
  await user.click(open);
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: label }));
  return () => reads;
}

describe("closing someone's connections", () => {
  const press = (answer: unknown) =>
    confirm("Close live connections", "Close connections", answer);

  it("names the number", async () => {
    await press({ closed_sockets: 2 });
    expect(await screen.findByText("Closed 2 connections")).toBeTruthy();
    expect(screen.queryByText(/may be more/)).toBeNull();
  });

  it("says when there may be more", async () => {
    await press({ closed_sockets: 3, complete: false });
    expect(await screen.findByText("Closed 3 connections")).toBeTruthy();
    expect(screen.getByText("There may be more.")).toBeTruthy();
  });

  it("says when nothing is known yet, and reads the account again", async () => {
    const later = vi.spyOn(globalThis, "setTimeout");
    const reads = await press(
      new AdminApiError("No answer in time.", 503, "GATEWAY_UNAVAILABLE"),
    );
    expect(
      await screen.findByText(
        "It is not known yet whether connections were closed",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Unable to close/)).toBeNull();

    await expect.poll(reads).toBe(2);
    const reload = later.mock.calls.find(([, ms]) => ms === 20_000)?.[0];
    (reload as () => void)();
    await expect.poll(reads).toBe(3);
  });

  it("still says when it failed", async () => {
    await press(new AdminApiError("Broken", 500));
    expect(await screen.findByText(/Unable to close/)).toBeTruthy();
  });
});

describe("suspending someone", () => {
  it.each([
    [{ closed_sockets: 1 }, "Closed 1 live connection."],
    [
      { closed_sockets: 2, complete: false },
      "Closed 2 live connections. There may be more.",
    ],
    [
      { closed_sockets: null },
      "It is not known yet whether live connections were closed.",
    ],
  ])("says what is known: %j", async (answer, text) => {
    await confirm("Suspend sign-in", "Suspend", { person: null, ...answer });
    expect(await screen.findByText(text)).toBeTruthy();
  });
});

describe("a disconnect in the audit log", () => {
  it.each([
    [{ closed_sockets: 0 }, "0 connections closed"],
    [{ closed_sockets: 3 }, "3 connections closed"],
    [
      { closed_sockets: 3, complete: false },
      "3 connections closed, maybe more",
    ],
    [
      { error: "gateway_unavailable" },
      "Not known whether connections were closed",
    ],
  ])("%j", (after, text) => {
    const entry = { action: "user.disconnect", before: null, after };
    expect(describeChange(entry as unknown as AdminAuditEntry)).toBe(text);
  });
});
