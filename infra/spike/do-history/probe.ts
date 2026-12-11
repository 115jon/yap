// Throwaway probe (rev 2) for the Durable Object adoption spike (docs/alchemy.md).
// Each class keeps one value in SQLite storage so a lost or replaced
// namespace shows up as a missing value.
import { DurableObject } from "cloudflare:workers";

class Probe extends DurableObject {
  async read(): Promise<string | null> {
    return (await this.ctx.storage.get<string>("value")) ?? null;
  }
  async write(value: string): Promise<void> {
    await this.ctx.storage.put("value", value);
  }
}

export class MeetingRoom extends Probe {}
export class VoiceRoom extends Probe {}
export class RateLimiterDO extends Probe {}
export {
  MeetingRoom as RootMeetingRoom,
  VoiceRoom as RootVoiceRoom,
  RateLimiterDO as RootRateLimiterDO,
};

type Env = Record<string, DurableObjectNamespace<Probe>>;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const out: Record<string, string | null> = {};
    for (const binding of ["MEETING_ROOM", "VOICE_ROOM", "RATE_LIMITER"]) {
      const ns = env[binding];
      if (!ns) continue;
      const stub = ns.getByName("probe");
      const value = url.searchParams.get("write");
      if (value) await stub.write(`${binding}:${value}`);
      out[binding] = await stub.read();
    }
    return Response.json(out);
  },
};
