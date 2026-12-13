import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { KOVA_REVOCATION_TTL_S } from "../../src/server/revocation-protocol";

function registry() {
  const namespace = env.REVOCATIONS;
  if (!namespace) throw new Error("REVOCATIONS is not bound");
  return namespace.get(namespace.idFromName(crypto.randomUUID()));
}

async function post(stub: DurableObjectStub, path: string, body: unknown) {
  return stub.fetch(`https://internal${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function check(
  stub: DurableObjectStub,
  sid: string | undefined,
  uid: string,
) {
  const res = await post(stub, "/check", { sid, uid });
  expect(res.status).toBe(200);
  return (await res.json()) as {
    session?: { at: number; except?: string };
    user?: { at: number; except?: string };
  };
}

describe("RevocationRegistry", () => {
  it("answers with no markers before anything is revoked", async () => {
    expect(await check(registry(), "s1", "u1")).toEqual({});
  });

  it("reads a session revocation straight after writing it", async () => {
    const stub = registry();
    const at = Date.now();
    expect(
      (await post(stub, "/revoke", { kind: "session", id: "s1", at })).status,
    ).toBe(200);
    expect(await check(stub, "s1", "u1")).toEqual({ session: { at } });
    // Another session of the same user is unaffected.
    expect(await check(stub, "s2", "u1")).toEqual({});
  });

  it("keeps a user revocation with its excepted session", async () => {
    const stub = registry();
    const at = Date.now();
    await post(stub, "/revoke", { kind: "user", id: "u1", at, except: "keep" });
    expect(await check(stub, "s1", "u1")).toEqual({
      user: { at, except: "keep" },
    });
    expect(await check(stub, undefined, "u1")).toEqual({
      user: { at, except: "keep" },
    });
  });

  it("lets a later revocation replace the earlier one", async () => {
    const stub = registry();
    const at = Date.now();
    await post(stub, "/revoke", { kind: "user", id: "u1", at, except: "keep" });
    await post(stub, "/revoke", { kind: "user", id: "u1", at: at + 5 });
    expect(await check(stub, undefined, "u1")).toEqual({
      user: { at: at + 5 },
    });
  });

  it("forgets a marker after its time to live, and prunes it on the next write", async () => {
    const stub = registry();
    const old = Date.now() - (KOVA_REVOCATION_TTL_S + 5) * 1000;
    await post(stub, "/revoke", { kind: "session", id: "old", at: old });
    expect(await check(stub, "old", "u1")).toEqual({});

    await post(stub, "/revoke", { kind: "session", id: "new", at: Date.now() });
    await runInDurableObject(stub, (_instance, state) => {
      const rows = [
        ...state.storage.sql.exec<{ id: string }>("SELECT id FROM markers"),
      ];
      expect(rows.map((row) => row.id)).toEqual(["new"]);
    });
  });

  it("rejects malformed requests", async () => {
    const stub = registry();
    expect(
      (await post(stub, "/revoke", { kind: "device", id: "x", at: 1 })).status,
    ).toBe(400);
    expect(
      (await post(stub, "/revoke", { kind: "user", id: "", at: 1 })).status,
    ).toBe(400);
    expect(
      (await post(stub, "/revoke", { kind: "user", id: "x", at: "now" }))
        .status,
    ).toBe(400);
    expect((await post(stub, "/check", { sid: "s" })).status).toBe(400);
    expect((await post(stub, "/nope", {})).status).toBe(404);
    expect((await stub.fetch("https://internal/check")).status).toBe(405);
  });
});
