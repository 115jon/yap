import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import {
  issueSocketTicket,
  verifySocketTicket,
} from "../../src/lib/voice/socket-ticket";
import { GatewayOp } from "../../src/lib/gateway-protocol";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
} from "../realtime-admission";

// Op 15, op 16 and the participants of Ready and Resumed belong to voice rooms.
// The global gateway carries chat sessions and sends none of them.

type Audience = "global" | "room";
type Frame = { op: number; d: any };
interface Client {
  socket: WebSocket;
  frames: Frame[];
  id: string;
}

function waitFor(client: Client, wanted: (frame: Frame) => boolean) {
  return vi.waitFor(
    () => {
      const found = client.frames.find(wanted);
      if (!found) throw new Error("the frame has not arrived");
      return found;
    },
    { timeout: 4_000, interval: 5 },
  );
}

/** Opens a socket and records every frame it gets. */
async function open(
  audience: Audience,
  name: string,
  subject: string,
): Promise<Client> {
  const roomSlug = audience === "global" ? "global-gateway" : name;
  const claims = { accessMode: "authenticated" as const, audience, roomSlug };
  const ticket = await issueSocketTicket(
    {
      ...claims,
      expiresAt: Date.now() + 60_000,
      nonce: crypto.randomUUID(),
      subject,
    },
    env.CALLS_APP_SECRET,
  );
  const verified = await verifySocketTicket(ticket, env.CALLS_APP_SECRET, {
    ...claims,
    now: Date.now(),
  });
  if (!verified.ok) throw new Error("the test ticket was refused");
  const response = await env.MEETING_ROOM.get(
    env.MEETING_ROOM.idFromName(name),
  ).fetch(
    audience === "global"
      ? "https://internal/api/gateway?v=1"
      : `https://internal/api/channels/${name}/ws?v=1`,
    {
      headers: appendRealtimeAdmissionHeaders(
        new Headers({
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": "ralph.realtime.v1",
        }),
        await createRealtimeAdmissionContext(verified.claims),
      ),
    },
  );
  const socket = response.webSocket;
  if (!socket) throw new Error("the socket was refused");
  const client: Client = { socket, frames: [], id: "" };
  socket.addEventListener("message", (event) => {
    client.frames.push(JSON.parse(event.data as string) as Frame);
  });
  socket.accept();
  await waitFor(client, (frame) => frame.op === GatewayOp.Hello);
  return client;
}

const send = (client: Client, op: number, d: unknown) =>
  client.socket.send(JSON.stringify({ op, d }));

async function join(audience: Audience, name: string, subject: string) {
  const client = await open(audience, name, subject);
  send(client, GatewayOp.Identify, { name: subject });
  const ready = await waitFor(client, (frame) => frame.op === GatewayOp.Ready);
  client.id = ready.d.participant_id;
  return { client, participants: ready.d.participants };
}

/** Resolves when the object has answered `client`, so all it sent before is in. */
async function settled(client: Client) {
  const answered = new Promise<void>((resolve) => {
    client.socket.addEventListener("message", (event) => {
      const frame = JSON.parse(event.data as string) as Frame;
      if (frame.op === GatewayOp.HeartbeatACK) resolve();
    });
  });
  send(client, GatewayOp.Heartbeat, { settle: true });
  await answered;
}

it.each([
  { audience: "global" as const, actions: [], others: 0 },
  {
    audience: "room" as const,
    actions: ["join", "update", "update", "leave"],
    others: 1,
  },
])(
  "sends voice states and participants in a room only ($audience)",
  async ({ audience, actions, others }) => {
    const name = crypto.randomUUID();
    const watcher = (await join(audience, name, "watcher")).client;
    const first = await join(audience, name, "speaker");
    expect(first.participants).toHaveLength(others);
    send(first.client, GatewayOp.VoiceStateUpdate, { self_mute: false });
    await settled(first.client);

    // Lost and resumed.
    first.client.socket.close();
    const again = await open(audience, name, "speaker");
    send(again, GatewayOp.Resume, {
      session_id: first.client.id,
      seq_ack: 0,
    });
    const resumed = await waitFor(
      again,
      (frame) => frame.op === GatewayOp.Resumed,
    );
    // In a room this roster has the resumed participant too.
    expect(resumed.d.participants).toHaveLength(others * 2);
    await settled(again);

    // The object closes a socket once its leave is handled.
    const left = new Promise((resolve) =>
      again.socket.addEventListener("close", resolve),
    );
    send(again, GatewayOp.ClientDisconnect, {});
    await left;
    await settled(watcher);
    expect(
      watcher.frames
        .filter((frame) => frame.op === GatewayOp.VoiceStateUpdate)
        .map((frame) => frame.d.action),
    ).toEqual(actions);
    watcher.socket.close(1000, "done");
  },
);

it("sends no participant profile on the global gateway", async () => {
  const name = crypto.randomUUID();
  const watcher = (await join("global", name, "watcher")).client;
  await join("global", name, "speaker");
  // A second session refreshes the first one's stored profile.
  await join("global", name, "speaker");
  await settled(watcher);
  expect(
    watcher.frames.filter((frame) => frame.op === GatewayOp.ProfileUpdate),
  ).toEqual([]);
  watcher.socket.close(1000, "done");
});
