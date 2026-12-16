// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "",
}));
vi.mock("@/lib/platform", () => ({
  getApiBaseUrl: () => "https://meet.test",
}));

import {
  readAuthState,
  resetAuthStateForTests,
  transition,
} from "../../auth-state";
import {
  beginCallAdmission,
  clearVoiceAdmissionsForTests,
  prefetchVoiceAdmission,
  takeRoomSocketTicket,
  takeVoiceSocketTicket,
} from "../voice-admission-client";

const target = {
  channelId: "channel",
  roomSlug: "voice-server-channel",
  serverId: "server",
};

let issued = 0;

/** The admission the fake server grants: tickets only for what was asked. */
type AdmissionAnswer = {
  access_mode: string;
  room_slug: string;
  expires_at: number;
  participant_id: string;
  room_ticket?: string;
  voice_ticket?: string;
  media?: { participant_id: string; voice_token: string };
};

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  clearVoiceAdmissionsForTests();
  issued = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      issued += 1;
      const body = JSON.parse(String(init.body)) as {
        roomSlug: string;
        sockets: string[];
        media: boolean;
      };
      const answer: AdmissionAnswer = {
        access_mode: "authenticated",
        room_slug: body.roomSlug,
        expires_at: Date.now() + 60_000,
        participant_id: `participant-${issued}`,
      };
      if (body.sockets.includes("room")) answer.room_ticket = `room-${issued}`;
      if (body.sockets.includes("voice"))
        answer.voice_ticket = `voice-${issued}`;
      if (body.media)
        answer.media = {
          participant_id: `participant-${issued}`,
          voice_token: `token-${issued}`,
        };
      return Response.json(answer);
    }),
  );
  expect(
    (
      await transition(0, {
        state: "signed-in",
        token: "tok",
        userId: "user-1",
      })
    ).ok,
  ).toBe(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps a join's admission through an auth change that keeps the account", async () => {
  prefetchVoiceAdmission(target);
  beginCallAdmission(target);
  const current = readAuthState()!;
  // An outbound sign-in attempt recorded by this account notifies listeners
  // but keeps the account.
  expect(
    (
      await transition(current.rev, {
        state: "signed-in",
        token: "tok",
        userId: "user-1",
        attempt: { rev: current.rev + 1, startedAt: Date.now() },
      })
    ).ok,
  ).toBe(true);

  await takeRoomSocketTicket(target);
  await takeVoiceSocketTicket(target, null);
  expect(fetch).toHaveBeenCalledOnce();
});

it("drops a join's admission when the account changes", async () => {
  beginCallAdmission(target);
  const current = readAuthState()!;
  await transition(current.rev, {
    state: "signed-in",
    token: "tok-other",
    userId: "user-2",
  });

  await takeRoomSocketTicket(target);
  // No shared join: the room socket asks for its own ticket only.
  expect(fetch).toHaveBeenCalledOnce();
  expect(
    JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]!.body)),
  ).toMatchObject({ sockets: ["room"] });
});
