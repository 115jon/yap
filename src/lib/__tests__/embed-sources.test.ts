import { describe, expect, it } from "vitest";
import {
  EMBED_SOURCE_HOSTS,
  EXCLUDED_EMBED_HOST_NAMES,
  HEDGE_DELAY_MS,
  INSTAGRAM_MEDIA_HOSTS,
  INSTAGRAM_SOURCE_ORDER,
  SIGNED_URL_MARGIN_MS,
  TIKTOK_MEDIA_HOSTS,
  TIKTOK_SOURCE_PLAN,
  earliestSignedExpiryMs,
  hostMatchesPolicy,
  isExcludedEmbedHost,
  isNotAPostText,
  signedExpiriesMs,
  stripServicePromo,
  ttlSecondsBeforeExpiry,
} from "../embed-sources";

describe("the plan", () => {
  it("asks TikTok's player API, then tnktok (hedged), then tikwm, then the page", () => {
    expect(TIKTOK_SOURCE_PLAN.hedged).toEqual(["player-api", "tnktok"]);
    expect(TIKTOK_SOURCE_PLAN.then).toEqual(["tikwm", "page"]);
    expect(HEDGE_DELAY_MS).toBe(700);
  });

  it("asks Instagram's embed page, then kkinstagram, and the session last", () => {
    expect(INSTAGRAM_SOURCE_ORDER).toEqual([
      "embed-page",
      "kkinstagram",
      "public-page",
      "session",
    ]);
  });

  it("never names an excluded service as a source", () => {
    for (const host of Object.values(EMBED_SOURCE_HOSTS)) {
      expect(isExcludedEmbedHost(host)).toBe(false);
    }
  });
});

describe("excluded services", () => {
  it.each(EXCLUDED_EMBED_HOST_NAMES)(
    "excludes %s on any tld and subdomain",
    (name) => {
      expect(isExcludedEmbedHost(`${name}.com`)).toBe(true);
      expect(isExcludedEmbedHost(`d.${name}.app`)).toBe(true);
    },
  );

  it("does not exclude the services we do ask", () => {
    expect(isExcludedEmbedHost("tnktok.com")).toBe(false);
    expect(isExcludedEmbedHost("kkinstagram.com")).toBe(false);
  });

  it("never lets an excluded host through a media policy", () => {
    expect(
      hostMatchesPolicy("kirkstagram.cdninstagram.com", INSTAGRAM_MEDIA_HOSTS),
    ).toBe(false);
  });
});

describe("media host policy", () => {
  it.each([
    "scontent.cdninstagram.com",
    "scontent-ord5-2.cdninstagram.com",
    "instagram.fnqn4-1.fna.fbcdn.net",
    "fbcdn.net",
  ])("allows Instagram media from %s", (host) => {
    expect(hostMatchesPolicy(host, INSTAGRAM_MEDIA_HOSTS)).toBe(true);
  });

  it.each([
    "evil-fbcdn.net",
    "evilfbcdn.net",
    "fbcdn.net.evil.com",
    "cdninstagram.com.evil.io",
    "xcdninstagram.com",
    "fbcdn.net.",
    "instagram.com",
    "",
  ])("refuses %s", (host) => {
    expect(hostMatchesPolicy(host, INSTAGRAM_MEDIA_HOSTS)).toBe(false);
  });

  it("allows TikTok CDN domains, not look-alikes", () => {
    expect(
      hostMatchesPolicy("v16m-default.tiktokcdn-us.com", TIKTOK_MEDIA_HOSTS),
    ).toBe(true);
    expect(hostMatchesPolicy("evil-tiktokcdn-us.com", TIKTOK_MEDIA_HOSTS)).toBe(
      false,
    );
    expect(
      hostMatchesPolicy("v16m.tiktokcdn-us.com.evil.io", TIKTOK_MEDIA_HOSTS),
    ).toBe(false);
    expect(hostMatchesPolicy("tiktokcdn.org", TIKTOK_MEDIA_HOSTS)).toBe(false);
  });

  it("is case-insensitive", () => {
    expect(
      hostMatchesPolicy("SCONTENT.CDNINSTAGRAM.COM", INSTAGRAM_MEDIA_HOSTS),
    ).toBe(true);
  });
});

describe("signed-URL expiry", () => {
  const TIKTOK_VIDEO =
    "https://v16m-default.tiktokcdn-us.com/ba26aec88c1f8f16934642d822334cbe/6b0b91df/video/tos/useast5/x/?a=1988";
  const KK_IMAGE =
    "https://instagram.fnqn4-1.fna.fbcdn.net/v/t51.82787-15/a.jpg?_nc_cat=107&oh=00_AQ&oe=6B11035D";
  const TIKTOK_IMAGE =
    "https://p19-common-sign.tiktokcdn-us.com/a~tplv.jpeg?dr=8834&x-expires=1795982400&x-signature=7C%2B";

  it("reads the expiry from a TikTok video path, a Meta oe parameter and x-expires", () => {
    expect(signedExpiriesMs(TIKTOK_VIDEO)).toEqual([0x6b0b91df * 1000]);
    expect(signedExpiriesMs(KK_IMAGE)).toEqual([1796277085 * 1000]);
    expect(signedExpiriesMs(TIKTOK_IMAGE)).toEqual([1795982400 * 1000]);
  });

  it("reads nothing from an unsigned URL", () => {
    expect(signedExpiriesMs("https://example.com/a.jpg?oe=zzzz")).toEqual([]);
    expect(earliestSignedExpiryMs("https://example.com/a.jpg")).toBeNull();
  });

  it("takes the earliest expiry in a JSON blob", () => {
    const blob = JSON.stringify({ a: KK_IMAGE, b: TIKTOK_IMAGE });
    expect(earliestSignedExpiryMs(blob)).toBe(1795982400 * 1000);
  });

  it("caps a cache TTL below the expiry minus the margin", () => {
    const now = 1795982400 * 1000 - 3_600_000;
    expect(ttlSecondsBeforeExpiry(20 * 60, TIKTOK_IMAGE, now)).toBe(20 * 60);
    expect(ttlSecondsBeforeExpiry(7200, TIKTOK_IMAGE, now)).toBe(
      3600 - SIGNED_URL_MARGIN_MS / 1000,
    );
  });

  it("keeps nothing once a signature has lapsed or is inside the margin", () => {
    const expiry = 1795982400 * 1000;
    expect(ttlSecondsBeforeExpiry(600, TIKTOK_IMAGE, expiry + 1)).toBe(0);
    expect(
      ttlSecondsBeforeExpiry(600, TIKTOK_IMAGE, expiry - SIGNED_URL_MARGIN_MS),
    ).toBe(0);
  });

  it("leaves unsigned data on its own TTL", () => {
    expect(ttlSecondsBeforeExpiry(600, "https://example.com/a.jpg")).toBe(600);
  });
});

describe("service promo", () => {
  it("drops lines that name the service or pitch it", () => {
    expect(
      stripServicePromo(
        "A pretty historic day\nPowered by fxTikTok\nSupport us on Ko-fi",
      ),
    ).toBe("A pretty historic day");
  });

  it("drops a trailing 'via' credit naming the service", () => {
    expect(stripServicePromo("Cool clip - via tnktok")).toBe("Cool clip");
  });

  it("keeps ordinary text, emoji and line breaks", () => {
    expect(stripServicePromo("A pretty historic day 🏅💫\n\nSecond line")).toBe(
      "A pretty historic day 🏅💫\n\nSecond line",
    );
  });

  it("is undefined when nothing is left", () => {
    expect(stripServicePromo("tnktok")).toBeUndefined();
    expect(stripServicePromo(undefined)).toBeUndefined();
  });
});

describe("pages that are not posts", () => {
  it.each([
    "Notice",
    "❌ Video unavailable",
    "Instagram",
    "Login • Instagram",
    "Just a moment...",
    "This post is no longer available. It may have been deleted.",
    "Due to a legal request, this service is no longer available.",
    "",
    undefined,
  ])("%s", (text) => {
    expect(isNotAPostText(text)).toBe(true);
  });

  it("lets a real title through", () => {
    expect(isNotAPostText("NASA (@nasa)")).toBe(false);
    expect(isNotAPostText("Legend says you can still hear it echoing.")).toBe(
      false,
    );
  });
});
