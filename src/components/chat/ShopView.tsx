/**
 * Collectibles shop. Every item is free to equip; the source shop's price is
 * shown struck through in the detail view. Featured opens on the newest collection,
 * then a rail of collections and a row per collection; each type tab is a
 * grid grouped by collection; a collection opens its own page. Item detail
 * previews the item on the user's own avatar, card or name before equipping.
 */

import { ShopItemCard } from "@/components/chat/collectibles/ShopItemCard";
import { describeApiError } from "@/lib/api-errors";
import { ShopItemDetail } from "@/components/chat/collectibles/ShopItemDetail";
import type { PreviewIdentity } from "@/components/chat/collectibles/CollectiblePreviews";
import { useCollectiblesCatalog } from "@/components/chat/collectibles/hooks";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/input";
import { Num } from "@/components/ui/num";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, tabId } from "@/components/ui/tabs";
import { applyCollectible } from "@/lib/collectible-apply-client";
import {
  collectionHeroArt,
  collectionStripArt,
  resizedShopImageUrl,
} from "@/lib/collectible-assets";
import {
  buildCollectionSections,
  collectionStatus,
  COLLECTIBLE_KINDS,
  countSectionItems,
  groupVariantFamilies,
  KIND_COPY,
  type CollectionSection,
  type VariantFamily,
} from "@/lib/collectible-catalog-view";
import { selectedSkuForKind } from "@/lib/collectible-selection";
import type {
  CollectibleCatalogCategory,
  CollectibleCatalogItem,
  CollectibleKind,
} from "@/lib/collectibles-catalog";
import { getDisplayName } from "@/lib/display-name";
import { useIsMobile } from "@/hooks/useMediaQuery";
import { getAuthAssetUrl } from "@/lib/platform";
import { useChatActions, useChatStore } from "@/stores/chat-store";
import {
  startTransition,
  useCallback,
  useDeferredValue,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

type ShopViewProps = {
  onMenuClick: () => void;
};

type ShopTab = "featured" | CollectibleKind;

const FEATURED_ROWS = 6;
const RAIL_ITEMS = 12;
/** Whole-cell tiles, packed tight: the tile edge is the only divider. */
const GRID_CLASS =
  "grid grid-cols-2 gap-3 md:grid-cols-[repeat(auto-fill,minmax(176px,1fr))]";

function StatusChip({ category }: { category: CollectibleCatalogCategory }) {
  const status = collectionStatus(category);
  if (!status) return null;
  return (
    // Sits on collection art, so it carries its own media scrim and ink.
    <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-sm bg-black/64 px-1.5 text-ui-xs font-medium text-white">
      <Icon name={status.tone === "leaving" ? "clock" : "lock"} size="xs" />
      {status.label}
    </span>
  );
}

// The media proxy can reject a resize when the source is smaller than
// requested. Retry the original once and keep the text usable if both fail.
function CollectionImage({
  src,
  original,
  ...props
}: {
  src: string;
  original?: string;
  className: string;
  loading?: "lazy";
  style?: React.CSSProperties;
}) {
  const [failed, setFailed] = useState<string>();
  const url = failed === src ? original : src;
  if (!url || (failed && failed === original)) return null;
  return (
    <img
      {...props}
      alt=""
      decoding="async"
      src={url}
      onError={() => setFailed(url)}
    />
  );
}

function CollectionHero({
  category,
  itemCount,
  onBrowse,
}: {
  category: CollectibleCatalogCategory;
  itemCount: number;
  onBrowse?: () => void;
}) {
  const art = collectionHeroArt(category, 1600);
  const logo = category.heroLogoUrl ?? category.logoUrl;
  const description = category.marketingTitle || category.summary;
  return (
    <section
      aria-label={category.name}
      className="@container overflow-hidden rounded-lg border border-line bg-ply-2"
    >
      {art ? (
        <div className="relative" style={{ background: category.background }}>
          <CollectionImage
            key={art.src}
            src={art.src}
            original={category.heroBannerUrl || category.bannerUrl}
            className="block h-auto w-full"
            style={{ aspectRatio: `auto ${art.aspect}` }}
          />
          {category.heroBannerUrl && logo ? (
            <CollectionImage
              key={logo}
              src={resizedShopImageUrl(logo, 640, 448) ?? logo}
              original={logo}
              className="absolute top-1/2 left-[4%] only:hidden max-h-[70%] w-[32%] max-w-80 -translate-y-1/2 object-contain"
            />
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-3 p-4 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-6 @lg:px-5">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-ui-lg font-semibold text-balance text-ink-1 [overflow-wrap:anywhere]">
              {category.name}
            </h2>
            <span className="shrink-0 text-ui-sm text-ink-2">
              <Num>{itemCount}</Num> {itemCount === 1 ? "item" : "items"}
            </span>
            <StatusChip category={category} />
          </div>
          {description && description !== category.name ? (
            <p className="max-w-prose text-ui-sm text-pretty text-ink-2">
              {description}
            </p>
          ) : null}
        </div>
        {onBrowse ? (
          <Button type="button" onClick={onBrowse} className="shrink-0">
            Browse collection
            <Icon name="arrowRight" size="sm" />
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function CollectionCard({
  category,
  onOpen,
}: {
  category: CollectibleCatalogCategory;
  onOpen: () => void;
}) {
  // Some featured blocks are only 519px wide.
  const block = category.featuredBlockUrl
    ? resizedShopImageUrl(category.featuredBlockUrl, 512, 229)
    : null;
  const src = block ?? collectionStripArt(category, 520)?.src;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group/collection flex w-[220px] shrink-0 snap-start flex-col gap-2 rounded-lg text-start outline-none [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus md:w-[260px]"
    >
      <span
        className="relative block aspect-[1037/463] w-full overflow-hidden rounded-lg border border-line bg-ply-2 transition-[scale] duration-(--dur-1) ease-out group-active/collection:scale-(--motion-press)"
        style={
          category.background ? { background: category.background } : undefined
        }
      >
        {src ? (
          <CollectionImage
            key={src}
            src={src}
            original={
              category.featuredBlockUrl ||
              category.bannerUrl ||
              category.heroBannerUrl
            }
            loading="lazy"
            className="absolute inset-0 h-full w-full object-contain"
          />
        ) : null}
        <span className="absolute start-2 top-2">
          <StatusChip category={category} />
        </span>
      </span>
      <span className="line-clamp-2 px-0.5 text-ui-row font-medium text-ink-1 underline-offset-[3px] pointer-fine:group-hover/collection:underline">
        {category.name}
      </span>
    </button>
  );
}

function SectionHeading({
  title,
  count,
  action,
  id,
}: {
  title: string;
  count?: number;
  action?: React.ReactNode;
  id?: string;
}) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <h2
        id={id}
        className="min-w-0 truncate text-ui-md font-semibold text-ink-1"
      >
        {title}
      </h2>
      {count != null ? <Num className="text-ink-3">{count}</Num> : null}
      {action ? <span className="ms-auto shrink-0">{action}</span> : null}
    </div>
  );
}

function LoadingGrid() {
  return (
    <div className={GRID_CLASS} aria-hidden="true">
      {Array.from({ length: 8 }, (_, index) => (
        // Static placeholders at the real tile size; nothing pulses.
        <span
          key={index}
          className="flex flex-col overflow-hidden rounded-lg border border-line bg-ply-2"
        >
          <Skeleton className="aspect-[4/3] rounded-none" />
          <span className="flex flex-col gap-1.5 px-3 pt-2.5 pb-3">
            <Skeleton className="h-3.5 w-2/3 rounded-xs" />
            <Skeleton className="h-3 w-1/3 rounded-xs" />
          </span>
        </span>
      ))}
    </div>
  );
}

export default function ShopView({ onMenuClick }: ShopViewProps) {
  const chatUser = useChatStore((state) => state.user);
  const { dispatch } = useChatActions();
  const { catalog, error: loadError, loading } = useCollectiblesCatalog();
  const [tab, setTab] = useState<ShopTab>("featured");
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query.trim());
  const [detail, setDetail] = useState<VariantFamily | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useIsMobile();
  const tabsId = useId();
  const panelId = `${tabsId}-panel`;
  const searchId = `${tabsId}-search`;

  const display = chatUser?.avatar_display ?? null;
  const identity = useMemo<PreviewIdentity>(
    () => ({
      avatarSrc: chatUser?.avatar_url
        ? getAuthAssetUrl(chatUser.avatar_url)
        : undefined,
      displayName: getDisplayName(chatUser, "You"),
      username: chatUser?.username ? `@${chatUser.username}` : undefined,
      display,
    }),
    [chatUser, display],
  );

  const categoriesById = useMemo(
    () => new Map((catalog?.categories ?? []).map((c) => [c.id, c] as const)),
    [catalog],
  );
  const equippedSkus = useMemo(
    () =>
      new Set(
        COLLECTIBLE_KINDS.map((kind) =>
          selectedSkuForKind(display, kind),
        ).filter(Boolean) as string[],
      ),
    [display],
  );
  const isEquipped = useCallback(
    (family: VariantFamily) =>
      family.variants.some((variant) => equippedSkus.has(variant.skuId)),
    [equippedSkus],
  );

  const sections = useMemo(
    () =>
      buildCollectionSections(catalog, {
        kinds: tab === "featured" ? undefined : [tab],
        query: deferredQuery,
      }),
    [catalog, deferredQuery, tab],
  );
  const allSections = useMemo(
    () => buildCollectionSections(catalog),
    [catalog],
  );
  const kindCounts = useMemo(() => {
    const counts = {} as Record<CollectibleKind, number>;
    for (const kind of COLLECTIBLE_KINDS) {
      counts[kind] = (catalog?.items ?? []).filter(
        (item) => item.kind === kind,
      ).length;
    }
    return counts;
  }, [catalog]);

  const collection = collectionId ? categoriesById.get(collectionId) : null;
  const collectionSection = collection
    ? allSections.find((section) => section.category.id === collection.id)
    : null;
  const heroSection = allSections[0] ?? null;

  const openCollection = (id: string) => {
    startTransition(() => setCollectionId(id));
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const changeTab = (next: ShopTab) => {
    startTransition(() => {
      setTab(next);
      setCollectionId(null);
    });
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const openDetail = useCallback((family: VariantFamily) => {
    setActionError(null);
    setDetail(family);
  }, []);

  const runApply = async (
    kind: CollectibleKind,
    item: CollectibleCatalogItem | null,
  ) => {
    if (!chatUser || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const { user } = await applyCollectible({
        catalog,
        kind,
        item,
        currentDisplay: chatUser.avatar_display ?? null,
      });
      dispatch({
        type: "SET_USER",
        user: {
          ...chatUser,
          avatar_display: user.avatar_display,
          nameplate_url: user.nameplate_url ?? undefined,
          nameplate_content_type: user.nameplate_content_type ?? undefined,
          updated_at: user.updated_at ?? chatUser.updated_at,
        },
      });
      dispatch({
        type: "UPDATE_MEMBER_PROFILE",
        userId: chatUser.id,
        avatar_display: user.avatar_display,
        nameplate_url: user.nameplate_url,
        nameplate_content_type: user.nameplate_content_type,
        updated_at: user.updated_at ?? undefined,
      });
    } catch (err) {
      setActionError(describeApiError(err, "equip that"));
    } finally {
      setBusy(false);
    }
  };

  const renderGrid = (items: CollectibleCatalogItem[], showKind = false) => (
    <div className={GRID_CLASS}>
      {groupVariantFamilies(items).map((family) => (
        <ShopItemCard
          key={family.key}
          family={family}
          category={categoriesById.get(family.base.categoryId)}
          identity={identity}
          equipped={isEquipped(family)}
          showKind={showKind}
          onOpen={openDetail}
        />
      ))}
    </div>
  );

  const renderRail = (items: CollectibleCatalogItem[]) => (
    <div className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 md:scroll-px-6 [touch-action:pan-x_pan-y] md:-mx-6 md:px-6">
      {groupVariantFamilies(items)
        .slice(0, RAIL_ITEMS)
        .map((family) => (
          <ShopItemCard
            key={family.key}
            family={family}
            category={categoriesById.get(family.base.categoryId)}
            identity={identity}
            equipped={isEquipped(family)}
            showKind
            onOpen={openDetail}
            className="w-[168px] shrink-0 snap-start md:w-[196px]"
          />
        ))}
    </div>
  );

  const renderSectionGrids = (list: CollectionSection[], showKind: boolean) =>
    list.map((section) => (
      <section
        key={section.category.id}
        aria-labelledby={`${tabsId}-${section.category.id}`}
        className="[contain-intrinsic-size:auto_640px] [content-visibility:auto]"
      >
        <SectionHeading
          id={`${tabsId}-${section.category.id}`}
          title={section.category.name}
          count={groupVariantFamilies(section.items).length}
          action={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => openCollection(section.category.id)}
            >
              View collection
            </Button>
          }
        />
        {renderGrid(section.items, showKind)}
      </section>
    ));

  let body: React.ReactNode;
  if (loading) {
    body = <LoadingGrid />;
  } else if (!catalog) {
    body = (
      <EmptyState
        className="pt-12"
        title="The shop didn't load"
        description={
          loadError ?? "Check your connection, then open the shop again."
        }
      />
    );
  } else if (collection && collectionSection) {
    body = (
      <div className="flex flex-col gap-8">
        <CollectionHero
          category={collection}
          itemCount={collectionSection.items.length}
        />
        {COLLECTIBLE_KINDS.map((kind) => {
          const items = collectionSection.items.filter(
            (item) => item.kind === kind,
          );
          if (!items.length) return null;
          return (
            <section key={kind} aria-labelledby={`${tabsId}-c-${kind}`}>
              <SectionHeading
                id={`${tabsId}-c-${kind}`}
                title={KIND_COPY[kind].many}
                count={groupVariantFamilies(items).length}
              />
              {renderGrid(items)}
            </section>
          );
        })}
      </div>
    );
  } else if (deferredQuery) {
    const total = countSectionItems(sections);
    body = (
      <div className="flex flex-col gap-8">
        <p role="status" className="text-ui-sm text-ink-2">
          {total
            ? `${total} ${total === 1 ? "result" : "results"} for “${deferredQuery}”`
            : `Nothing matches “${deferredQuery}”.`}
        </p>
        {renderSectionGrids(sections, tab === "featured")}
      </div>
    );
  } else if (tab === "featured") {
    body = (
      <div className="flex flex-col gap-8">
        {heroSection ? (
          <CollectionHero
            category={heroSection.category}
            itemCount={heroSection.items.length}
            onBrowse={() => openCollection(heroSection.category.id)}
          />
        ) : null}
        <section aria-labelledby={`${tabsId}-collections`}>
          <SectionHeading
            id={`${tabsId}-collections`}
            title="Collections"
            count={allSections.length}
          />
          <div className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 md:scroll-px-6 md:-mx-6 md:px-6">
            {allSections.map((section) => (
              <CollectionCard
                key={section.category.id}
                category={section.category}
                onOpen={() => openCollection(section.category.id)}
              />
            ))}
          </div>
        </section>
        {allSections.slice(0, FEATURED_ROWS).map((section) => (
          <section
            key={section.category.id}
            aria-labelledby={`${tabsId}-row-${section.category.id}`}
          >
            <SectionHeading
              id={`${tabsId}-row-${section.category.id}`}
              title={section.category.name}
              action={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => openCollection(section.category.id)}
                >
                  See all
                  <Icon name="chevronRight" size="sm" />
                </Button>
              }
            />
            {renderRail(section.items)}
          </section>
        ))}
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-8">
        {renderSectionGrids(sections, false)}
      </div>
    );
  }

  const tabItems = [
    { value: "featured" as const, label: "Featured" },
    ...COLLECTIBLE_KINDS.map((kind) => ({
      value: kind,
      label: KIND_COPY[kind].many,
      adornment: catalog ? (
        <Num className="text-ink-3">{kindCounts[kind]}</Num>
      ) : undefined,
    })),
  ];

  // One field: in the header bar on desktop, its own row under it on phones.
  const searchField = (
    <>
      <label htmlFor={searchId} className="sr-only">
        Search the shop
      </label>
      <Icon
        name="search"
        size="sm"
        className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-ink-3"
      />
      <Input
        id={searchId}
        type="search"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          if (collectionId) setCollectionId(null);
        }}
        placeholder="Search the shop"
        enterKeyHint="search"
        autoComplete="off"
        className="ps-8 max-md:h-10"
      />
    </>
  );
  const detailCategory = detail
    ? categoriesById.get(detail.base.categoryId)
    : undefined;

  return (
    <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-ply-0 text-ink-1">
      <header className="shrink-0 border-b border-line">
        {/* The 48px bar every column shares: title, then search. */}
        <div className="mx-auto flex h-[calc(48px+var(--safe-area-top,0px))] w-full max-w-[1400px] items-center gap-2 px-4 pt-[var(--safe-area-top,0px)] max-md:ps-2 md:px-6">
          <IconButton
            icon="menu"
            aria-label="Open navigation"
            variant="ghost"
            size={32}
            onClick={onMenuClick}
            className="lg:hidden"
          />
          {collection ? (
            <IconButton
              icon="back"
              aria-label="Back to the shop"
              variant="ghost"
              size={32}
              onClick={() => setCollectionId(null)}
            />
          ) : null}
          <h1 className="min-w-0 shrink truncate text-ui-xl font-semibold text-ink-1 max-md:text-ui-md">
            {collection ? collection.name : "Shop"}
          </h1>
          {isMobile ? null : (
            <div className="relative ms-auto w-64 shrink-0">{searchField}</div>
          )}
        </div>
        {isMobile ? (
          <div className="px-4 pb-2">
            <div className="relative">{searchField}</div>
          </div>
        ) : null}
        {collection ? null : (
          <div className="mx-auto w-full max-w-[1400px] px-4 md:px-6">
            <Tabs
              label="Collectible type"
              items={tabItems}
              value={tab}
              onValueChange={changeTab}
              idBase={tabsId}
              panelId={panelId}
              scrollable
              className="h-10 gap-5 max-md:h-11"
            />
          </div>
        )}
      </header>

      <div
        ref={scrollRef}
        id={panelId}
        role={collection ? "region" : "tabpanel"}
        aria-labelledby={collection ? undefined : tabId(tabsId, tab)}
        aria-label={collection ? collection.name : undefined}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="mx-auto w-full max-w-[1400px] px-4 pt-5 pb-[calc(var(--safe-area-bottom,0px)+2rem)] md:px-6 md:pt-6">
          {body}
        </div>
      </div>

      {detail ? (
        <ShopItemDetail
          key={detail.key}
          family={detail}
          category={detailCategory}
          identity={identity}
          currentDisplay={chatUser?.avatar_display}
          busy={busy}
          error={actionError}
          onOpenChange={(open) => {
            if (!open) setDetail(null);
          }}
          onEquip={(item) => void runApply(item.kind, item)}
          onRemove={(item) => void runApply(item.kind, null)}
        />
      ) : null}
    </div>
  );
}
