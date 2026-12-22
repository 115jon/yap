// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PERMISSIONS } from "@/lib/permissions";
import type { Channel } from "@/lib/types";

const stored = vi.hoisted(() => ({ allow: 0, deny: 0 }));
const api = vi.hoisted(() => ({
  apiGet: vi.fn((url: string) => {
    if (url.endsWith("/permissions")) {
      return Promise.resolve([
        { target_id: "r-team", target_type: "role", ...stored },
      ]);
    }
    if (url.endsWith("/roles")) {
      return Promise.resolve([
        { id: "r-everyone", name: "@everyone", is_default: true },
        { id: "r-team", name: "Team", is_default: false },
      ]);
    }
    return Promise.resolve([]);
  }),
  apiPut: vi.fn((_url: string, _body: unknown) => Promise.resolve({})),
  apiDelete: vi.fn(() => Promise.resolve({})),
  apiPatch: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@/lib/api-client", () => api);

import ChannelSettingsModal from "../ChannelSettingsModal";

const channel = {
  id: "ch-voice",
  server_id: "s-1",
  name: "lounge",
  channel_type: "voice",
  position: 0,
} as Channel;

afterEach(() => {
  cleanup();
  api.apiPut.mockClear();
});

async function openEditor() {
  render(
    <ChannelSettingsModal
      open
      serverId="s-1"
      channel={channel}
      onClose={() => {}}
      initialTab="permissions"
      initialOverrideId="r-team"
    />,
  );
  await screen.findByRole("radiogroup", { name: "Speak" });
}

describe("voice channel permissions: Mute members", () => {
  it("is not offered while it does nothing", async () => {
    Object.assign(stored, { allow: 0, deny: 0 });
    await openEditor();

    expect(
      screen.queryByRole("radiogroup", { name: "Mute members" }),
    ).toBeNull();
    expect(
      screen.getByRole("radiogroup", { name: "Move members" }),
    ).toBeInTheDocument();
  });

  it.each(["allow", "deny"] as const)(
    "keeps a stored %s when other changes are saved",
    async (side) => {
      Object.assign(stored, { allow: 0, deny: 0 });
      stored[side] = PERMISSIONS.MUTE_MEMBERS;
      await openEditor();

      const speak = screen.getByRole("radiogroup", { name: "Speak" });
      fireEvent.click(within(speak).getByRole("radio", { name: "Allow" }));
      fireEvent.click(screen.getByRole("button", { name: /^Save/ }));

      await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
      expect(api.apiPut.mock.calls[0]![1]).toEqual({
        target_type: "role",
        allow: PERMISSIONS.SPEAK | (side === "allow" ? stored.allow : 0),
        deny: side === "deny" ? stored.deny : 0,
      });
    },
  );
});
