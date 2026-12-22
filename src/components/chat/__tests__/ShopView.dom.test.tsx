// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import ShopView from "@/components/chat/ShopView";
import sample from "@/lib/__fixtures__/yapper-catalog.sample.json";
import { normalizeYapperCatalog } from "@/lib/collectibles-catalog";
import {
  primeCollectiblesCatalogCache,
  resetCollectiblesCatalogClient,
} from "@/lib/collectibles-catalog-client";

afterEach(() => {
  cleanup();
  resetCollectiblesCatalogClient();
});

it.each([true, false])(
  "keeps sync details out of the shop and opens the featured collection (stale=%s)",
  async (stale) => {
    const catalog = normalizeYapperCatalog(sample, new Date().toISOString());
    primeCollectiblesCatalogCache({ ...catalog, stale });
    render(<ShopView onMenuClick={vi.fn()} />);
    const header = within(screen.getByRole("banner"));
    expect(header.getByRole("heading", { name: "Shop" })).toBeTruthy();
    expect(header.queryByText(/free to equip|synced|out of date/i)).toBeNull();
    const browse = screen.getByRole("button", { name: "Browse collection" });
    const hero = browse.closest("section")!;
    const title = within(hero).getByRole("heading").textContent!;
    expect(hero.querySelector("img")?.style.aspectRatio).toMatch(/^auto /);
    const [banner, logo] = hero.querySelectorAll("img");
    for (const image of [banner, logo]) {
      expect(new URL(image.src).searchParams.get("fit")).toBe("contain");
    }
    screen.getByRole("tabpanel").scrollTo = vi.fn();
    fireEvent.click(browse);
    expect(header.getByRole("heading", { name: title })).toBeTruthy();
    fireEvent.click(header.getByRole("button", { name: "Back to the shop" }));
    expect(
      await screen.findByRole("button", { name: "Browse collection" }),
    ).toBeTruthy();
  },
);

it("retries a rejected collection resize once using the original art", () => {
  const catalog = normalizeYapperCatalog(sample, new Date().toISOString());
  primeCollectiblesCatalogCache(catalog);
  render(<ShopView onMenuClick={vi.fn()} />);
  const hero = screen
    .getByRole("button", { name: "Browse collection" })
    .closest("section")!;
  const banner = hero.querySelector("img")!;
  expect(banner.src).toContain("media.discordapp.net");
  fireEvent.error(banner);
  expect(banner.src).toBe(catalog.categories[0].heroBannerUrl);
  fireEvent.error(banner);
  expect(hero.contains(banner)).toBe(false);
  expect(
    within(hero).getByRole("button", { name: "Browse collection" }),
  ).toBeTruthy();
});
