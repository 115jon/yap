import { describe, expect, it } from "vitest";

import { earlyDataRejection } from "../early-data";

const ORIGIN = "https://yap.115jon.com";

function request(path: string, init: RequestInit = {}, early = true) {
  const headers = new Headers(init.headers);
  if (early) headers.set("Early-Data", "1");
  return new Request(`${ORIGIN}${path}`, { ...init, headers });
}

function expectTooEarly(response: Response | null) {
  expect(response?.status).toBe(425);
  expect(response?.headers.get("Cache-Control")).toBe("no-store");
  expect(response?.body).toBeNull();
}

describe("earlyDataRejection", () => {
  it.each([
    "/api/connections/github/callback?code=c&state=s",
    "/api/gifs?mode=register-share&id=1",
    "/api/shared-messages/tok",
    "/api/channels/c1/partytracks",
    "/api/channels/c1/partytracks/session/new",
  ])("answers an early GET %s with 425", (path) => {
    expectTooEarly(earlyDataRejection(request(path)));
  });

  it.each([
    "/api/gifs/?mode=register-share",
    "/api/gifs?mode=Register-Share",
    "/API/shared-messages/tok",
    "/api/Connections/x/callback",
    "/api/connections/x/callback/",
    "/api/shared-messages/tok/",
    "/api//shared-messages//tok",
    "/api/%67ifs?mode=register-share",
    "/api/shared-messages/%74ok",
    "/api/Channels/c1/PartyTracks/session/new",
    "/api/gifs///?mode=register-share",
    "/api/%E0%A4%A",
  ])(
    "answers an early GET %s with 425 despite router normalization",
    (path) => {
      expectTooEarly(earlyDataRejection(request(path)));
    },
  );

  it.each(["/api/gateway", "/api/channels/c1/ws", "/api/channels/c1/voice"])(
    "answers an early WebSocket upgrade on %s with 425",
    (path) => {
      expectTooEarly(
        earlyDataRejection(
          request(path, { headers: { Upgrade: "WebSocket" } }),
        ),
      );
    },
  );

  it.each([
    "/api/rt/gateway",
    "/api/rt/gateway/",
    "/API/RT/Gateway",
    "/api/rt/channels/c1/ws",
    "/api/rt/channels/c1/voice",
    "/api//rt/channels/c1/Voice/",
    "/api/%72t/channels/c1/ws",
  ])(
    "answers an early GET %s on the realtime gateway paths with 425",
    (path) => {
      expectTooEarly(earlyDataRejection(request(path)));
    },
  );

  it("lets an early GET of another /api/rt path through", () => {
    expect(earlyDataRejection(request("/api/rt/channels/c1/other"))).toBeNull();
  });

  it("answers an early upgrade on any path with 425", () => {
    expectTooEarly(
      earlyDataRejection(
        request("/anything", { headers: { Upgrade: "websocket" } }),
      ),
    );
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "answers an early %s with 425",
    (method) => {
      expectTooEarly(
        earlyDataRejection(request("/api/messages", { method, body: "{}" })),
      );
    },
  );

  it.each(["POST", "PUT"])(
    "answers an early %s to a partytracks route with 425",
    (method) => {
      expectTooEarly(
        earlyDataRejection(
          request("/api/channels/c1/partytracks/tracks/new", {
            method,
            body: "{}",
          }),
        ),
      );
    },
  );

  it("accepts the Cf-0rtt-Unique marker", () => {
    expectTooEarly(
      earlyDataRejection(
        new Request(`${ORIGIN}/api/shared-messages/tok`, {
          headers: { "Cf-0rtt-Unique": "abc123" },
        }),
      ),
    );
  });

  it.each([
    "/",
    "/api/healthz",
    "/api/gifs?mode=search&q=cat",
    "/api/gifs",
    "/api/shared-messages/tok/media/file.png",
    "/api/shared-messages/tok/preview-image",
    "/api/connections/github/begin",
    "/api/channels/c1/messages",
    "/api/channels/c1/wsx",
    "/api/gifs/?mode=search",
    "/API/shared-messages/tok/preview-image",
  ])("lets an early GET %s through", (path) => {
    expect(earlyDataRejection(request(path))).toBeNull();
    expect(earlyDataRejection(request(path, { method: "HEAD" }))).toBeNull();
  });

  it.each([
    ["GET", "/api/connections/github/callback?code=c"],
    ["GET", "/api/gifs?mode=register-share"],
    ["GET", "/api/shared-messages/tok"],
    ["GET", "/api/gateway"],
    ["POST", "/api/messages"],
    ["POST", "/api/channels/c1/partytracks/tracks/new"],
  ])("lets %s %s through without the header", (method, path) => {
    const init: RequestInit =
      method === "GET"
        ? { headers: { Upgrade: "websocket" } }
        : { method, body: "{}" };
    expect(earlyDataRejection(request(path, init, false))).toBeNull();
  });

  it("does not treat Early-Data: 0 as early data", () => {
    expect(
      earlyDataRejection(
        request(
          "/api/shared-messages/tok",
          { headers: { "Early-Data": "0" } },
          false,
        ),
      ),
    ).toBeNull();
  });
});
