import { describe, expect, it } from "vitest";

import {
  hasSessionCredentials,
  KOVA_SESSION_COOKIE_NAMES,
} from "@/lib/chat-entry";

const has = (cookie: string | null, authorization: string | null = null) =>
  hasSessionCredentials({ authorization, cookie });

describe("hasSessionCredentials", () => {
  it("counts an authorization header", () => {
    expect(has(null, "Bearer t")).toBe(true);
  });

  it("counts each cookie Kova reads a session from, however it is placed", () => {
    for (const name of KOVA_SESSION_COOKIE_NAMES) {
      expect(has(`${name}=v`)).toBe(true);
      expect(has(`a=b; ${name}=v; c=d`)).toBe(true);
      expect(has(`a=b;${name}=v`)).toBe(true);
    }
  });

  it("ignores cookies that cannot hold a session", () => {
    expect(has(null)).toBe(false);
    expect(has("")).toBe(false);
    expect(has("ralph_demo_session=a; __Host-yap_link_github=b")).toBe(false);
    expect(has("__cf_bm=a; cf_clearance=b; _ga=c")).toBe(false);
    // Names must match whole, and a session cookie needs a value.
    expect(has("x-better-auth.session_token=v")).toBe(false);
    expect(has("better-auth.session_token_multi-abc=v")).toBe(false);
    expect(has("better-auth.session_token=")).toBe(false);
    expect(has("better-auth.session_token")).toBe(false);
  });
});
