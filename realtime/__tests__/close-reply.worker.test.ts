// A client that closes without a status code (WebSocket.close() with no
// arguments) makes the room's webSocketClose see the reserved code 1005,
// which cannot be sent back. The room must still answer the close.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  issueSocketTicket,
  verifySocketTicket,
} from "../../src/lib/voice/socket-ticket";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
} from "../realtime-admission";

type Audience = "global" | "voice";

async function admissionHeaders(audience: Audience, roomSlug: string) {
  const claims = {
    accessMode: "public-demo" as const,
    audience,
    expiresAt: Date.now() + 60_000,
    nonce: crypto.randomUUID(),
    roomSlug,
    subject: "user-close-reply",
  };
  const ticket = await issueSocketTicket(claims, env.CALLS_APP_SECRET);
  const verification = await verifySocketTicket(ticket, env.CALLS_APP_SECRET, {
    accessMode: claims.accessMode,
    audience,
    now: Date.now(),
    roomSlug,
  });
  if (!verification.ok) throw new Error("Expected test ticket to verify");
  return appendRealtimeAdmissionHeaders(
    new Headers({ Upgrade: "websocket" }),
    await createRealtimeAdmissionContext(verification.claims),
  );
}

async function openSocket(audience: Audience): Promise<WebSocket> {
  const name = crypto.randomUUID();
  const roomSlug = audience === "global" ? "global-gateway" : name;
  const stub =
    audience === "global"
      ? env.MEETING_ROOM.get(env.MEETING_ROOM.idFromName(roomSlug))
      : env.VOICE_ROOM.get(env.VOICE_ROOM.idFromName(name));
  const path =
    audience === "global"
      ? "/api/gateway?v=1"
      : `/api/channels/${name}/voice?v=1`;
  const response = await stub.fetch(`https://internal${path}`, {
    headers: await admissionHeaders(audience, roomSlug),
  });
  const socket = response.webSocket;
  if (!socket) throw new Error(`no socket (${response.status})`);
  socket.accept();
  // The room's hello.
  await new Promise((resolve) =>
    socket.addEventListener("message", resolve, { once: true }),
  );
  return socket;
}

/** The close event the room answers with, or null if it stays silent. */
async function closeReply(
  socket: WebSocket,
  close: () => void,
): Promise<CloseEvent | null> {
  const reply = new Promise<CloseEvent>((resolve) =>
    socket.addEventListener("close", resolve, { once: true }),
  );
  close();
  return Promise.race([
    reply,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_000)),
  ]);
}

describe.each<Audience>(["global", "voice"])(
  "%s socket closed without a status code",
  (audience) => {
    it("gets a close reply", async () => {
      const socket = await openSocket(audience);
      const reply = await closeReply(socket, () => socket.close());
      expect(reply).not.toBeNull();
      expect(reply?.code).toBe(1000);
    });

    it("echoes a status code that can be sent", async () => {
      const socket = await openSocket(audience);
      const reply = await closeReply(socket, () => socket.close(4001, "bye"));
      expect(reply).toMatchObject({ code: 4001, reason: "bye" });
    });
  },
);
