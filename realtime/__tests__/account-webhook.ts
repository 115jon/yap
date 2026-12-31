import { env } from "cloudflare:workers";

// Loaded with the test file: the first load of a route takes seconds, which
// would count against the test that happens to ask first.
const path = "../../src/routes/api/auth/sync";
const { POST } = (await import(/* @vite-ignore */ path)) as {
  POST: (args: { request: Request }) => Promise<Response>;
};

/** A signed account webhook, as the sign-in service sends it. */
export async function deliverAccountWebhook(
  event: string,
  data: Record<string, unknown>,
): Promise<Response> {
  const secret = "webhook-secret";
  (env as unknown as Record<string, unknown>).KOVA_AUTH_WEBHOOK_SECRET = secret;
  const id = crypto.randomUUID();
  const body = JSON.stringify({
    id,
    timestamp: Date.now(),
    event,
    data,
  });
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(body),
  );
  const hex = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return POST({
    request: new Request("https://yap.test/api/auth/sync", {
      method: "POST",
      headers: {
        "x-webhook-signature": `sha256=${hex}`,
        "x-webhook-delivery": id,
      },
      body,
    }),
  });
}
