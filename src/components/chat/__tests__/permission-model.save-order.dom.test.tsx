// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PERMISSIONS } from "@/lib/permissions";

const api = vi.hoisted(() => ({
  apiGet: vi.fn((url: string) => {
    if (url.endsWith("/roles")) {
      return Promise.resolve([
        { id: "r-everyone", name: "@everyone", is_default: true },
        { id: "r-team", name: "Team", is_default: false },
      ]);
    }
    return Promise.resolve([]);
  }),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));

vi.mock("@/lib/api-client", () => api);

import { usePermissionOverrides } from "../channel-settings/permission-model";

afterEach(cleanup);

describe("saving overrides", () => {
  // The server checks each change against what the saver can do right then,
  // so hiding the channel from @everyone must not land before the rest.
  it("sends @everyone once the others are saved", async () => {
    let finishTeam: () => void = () => {};
    api.apiPut.mockImplementation((url: string) =>
      url.endsWith("/r-team")
        ? new Promise<void>((resolve) => {
            finishTeam = resolve;
          })
        : Promise.resolve(),
    );
    const { result } = renderHook(() =>
      usePermissionOverrides({
        serverId: "s-1",
        channelId: "ch-1",
        enabled: true,
      }),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => result.current.addOverride({ id: "r-team", type: "role" }));
    act(() => {
      result.current.setPermission(
        "r-everyone",
        PERMISSIONS.VIEW_CHANNELS,
        "deny",
      );
      result.current.setPermission(
        "r-team",
        PERMISSIONS.VIEW_CHANNELS,
        "allow",
      );
    });
    let saved: Promise<void> = Promise.resolve();
    act(() => {
      saved = result.current.save();
    });

    const sent = () => api.apiPut.mock.calls.map(([url]) => url);
    expect(sent()).toEqual(["/api/channels/ch-1/permissions/r-team"]);

    await act(async () => {
      finishTeam();
      await saved;
    });
    expect(sent()).toEqual([
      "/api/channels/ch-1/permissions/r-team",
      "/api/channels/ch-1/permissions/r-everyone",
    ]);
    expect(result.current.dirtyIds).toEqual([]);
  });
});
