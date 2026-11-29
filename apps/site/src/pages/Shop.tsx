import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { BETA_URL } from "../beta";
import { trackShop } from "../shop/analytics";
import { usePageTitle } from "../usePageTitle";
import {
  ALL_COLLECTION_HANDLE,
  COLLECTIONS,
  CURATION,
  SHOP_DOMAIN,
  applyPinnedOrder,
  fetchCollectionProducts,
  formatPrice,
  isShopConfigured,
  type CollectionHandle,
  type ShopCollection,
  type ShopProduct,
} from "../shop/fourthwall";

/** Per-collection load state: products, a pending fetch, or a failed one. */
type Slot =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly products: readonly ShopProduct[] }
  | { readonly status: "error" };

type Slots = Readonly<Record<CollectionHandle, Slot>>;

const LOADING_SLOTS: Slots = {
  shirts: { status: "loading" },
  hoodies: { status: "loading" },
  "posters-and-stickers": { status: "loading" },
};

/** Announced after every outbound link: product pages and checkout are Fourthwall's. */
const NEW_TAB = <span className="bw-sr"> (opens in a new tab)</span>;

/**
 * The Euphoria shop: Fourthwall's catalog shown in the site's Black Water
 * language, each piece set on dark stone. Product detail and checkout stay on
 * Fourthwall (every CTA is an outbound link); this page is the window onto the
 * store. When the Storefront API is unconfigured or unreachable it degrades to
 * links to the hosted collection pages. It never shows a product that is not
 * really for sale.
 */
export function Shop() {
  usePageTitle("Shop");
  const [slots, setSlots] = useState<Slots>(LOADING_SLOTS);
  const [allFallback, setAllFallback] = useState<readonly ShopProduct[] | null>(null);
  const [active, setActive] = useState<CollectionHandle>("shirts");

  useEffect(() => {
    trackShop("shop_view");
    const aborter = new AbortController();
    let failures = 0;
    for (const c of COLLECTIONS) {
      void fetchCollectionProducts(c.handle, { signal: aborter.signal })
        .then((products) => {
          setSlots((prev) => ({
            ...prev,
            [c.handle]: { status: "ready", products: applyPinnedOrder(products) },
          }));
        })
        .catch(() => {
          setSlots((prev) => ({ ...prev, [c.handle]: { status: "error" } }));
          failures += 1;
          // Every named collection failed → try Fourthwall's built-in "all"
          // catch-all once, so a handle rename can't blank the whole shop.
          if (failures === COLLECTIONS.length) {
            void fetchCollectionProducts(ALL_COLLECTION_HANDLE, { signal: aborter.signal })
              .then((products) => setAllFallback(applyPinnedOrder(products)))
              .catch(() => {});
          }
        });
    }
    return () => aborter.abort();
  }, []);

  // Featured: curated picks when configured, else the first available
  // shirts/hoodies (the flagship garments) once those collections load.
  const featured = useMemo<readonly ShopProduct[]>(() => {
    const loaded: ShopProduct[] = [];
    for (const c of COLLECTIONS) {
      const slot = slots[c.handle];
      if (slot.status === "ready") loaded.push(...slot.products);
    }
    if (CURATION.featuredSlugs.length > 0) {
      const bySlug = new Map(loaded.map((p) => [p.slug, p]));
      return CURATION.featuredSlugs
        .map((slug) => bySlug.get(slug))
        .filter((p): p is ShopProduct => p !== undefined);
    }
    const auto: ShopProduct[] = [];
    for (const handle of ["shirts", "hoodies"] as const) {
      const slot = slots[handle];
      if (slot.status !== "ready") continue;
      auto.push(...slot.products.filter((p) => p.available && p.image !== null).slice(0, 2));
    }
    return auto;
  }, [slots]);

  const activeCollection = COLLECTIONS.find((c) => c.handle === active)!;
  const activeSlot = slots[active];
  const promo = CURATION.promo;
  const count = activeSlot.status === "ready" ? activeSlot.products.length : 0;

  return (
    <div className="eu-shop">
      {/* ---- Masthead: the title, and what the shop is for ---------------- */}
      <header className="eu-shop-hero">
        <div className="eu-shop-hero__title">
          <p className="bw-eyebrow">The Shop · Official merchandise</p>
          <h1 className="bw-display">Euphoria Merch</h1>
          <p className="bw-lede">Rep the factions. Support the manga. Enter the world.</p>
        </div>
        <div className="eu-shop-hero__text">
          <p className="eu-shop-hero__body">
            Garments and prints from the EUPHORIA universe, sold through our store on Fourthwall. Every
            purchase helps fund the manga, from original art to printing.
          </p>
          <p className="bw-meta">Product pages and checkout open on Fourthwall, in a new tab.</p>
        </div>
      </header>

      {/* ---- Promo / discount callout (curation-driven) ------------------- */}
      {promo !== null && (
        <aside className="eu-shop-promo" aria-label="Current offer">
          <div className="eu-shop-promo__text">
            <p className="bw-eyebrow">Offer</p>
            <p className="eu-shop-promo__headline">{promo.headline}</p>
            <p className="eu-shop-promo__body">
              {promo.body}
              {promo.code !== undefined && (
                <>
                  {" "}
                  <code className="eu-shop-promo__code">{promo.code}</code>
                </>
              )}
            </p>
          </div>
          {promo.url !== undefined && (
            <a className="bw-btn bw-btn--secondary" href={promo.url} target="_blank" rel="noreferrer">
              Shop the offer
              {NEW_TAB}
            </a>
          )}
        </aside>
      )}

      {/* ---- Featured pieces ------------------------------------------------ */}
      {featured.length >= 2 && (
        <section className="eu-shop-section" aria-labelledby="eu-shop-featured">
          <h2 className="bw-heading eu-shop-section__title" id="eu-shop-featured">
            Featured pieces
          </h2>
          <ul className="eu-shop-features">
            {featured.slice(0, 4).map((p) => (
              <ProductCard key={p.id} product={p} feature />
            ))}
          </ul>
        </section>
      )}

      {/* ---- The collections, one at a time --------------------------------- */}
      <section
        className="eu-shop-section"
        aria-labelledby="eu-shop-collection"
        aria-busy={activeSlot.status === "loading"}
      >
        <div className="eu-shop-tabs" role="group" aria-label="Merch collections">
          {COLLECTIONS.map((c) => (
            <button
              key={c.handle}
              type="button"
              className="eu-shop-tab"
              aria-pressed={c.handle === active}
              onClick={() => {
                setActive(c.handle);
                trackShop("shop_collection_click", { collection: c.handle });
              }}
            >
              {c.title}
            </button>
          ))}
        </div>

        <div className="eu-shop-section__head">
          <h2 className="bw-heading" id="eu-shop-collection">
            {activeCollection.title}
          </h2>
          <p className="eu-shop-section__blurb">
            {activeCollection.blurb}
            {count > 0 && (
              <span className="eu-shop-section__count">
                {count} {count === 1 ? "piece" : "pieces"}
              </span>
            )}
          </p>
        </div>

        {activeSlot.status === "loading" && (
          <>
            <p className="bw-sr" role="status">
              Loading {activeCollection.title}…
            </p>
            <ul className="eu-shop-grid" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <li key={i} className="eu-shop-card eu-shop-card--skeleton">
                  <span className="eu-shop-card__plate">
                    <span className="eu-shop-card__stage" />
                  </span>
                  <span className="eu-shop-card__line" />
                  <span className="eu-shop-card__line eu-shop-card__line--short" />
                </li>
              ))}
            </ul>
          </>
        )}
        {activeSlot.status === "ready" &&
          (activeSlot.products.length > 0 ? (
            <ul className="eu-shop-grid">
              {activeSlot.products.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </ul>
          ) : (
            <CollectionFallback collection={activeCollection}>
              New pieces arrive here soon. Until then, the collection is open on our Fourthwall store.
            </CollectionFallback>
          ))}
        {activeSlot.status === "error" &&
          (allFallback !== null && allFallback.length > 0 ? (
            <>
              <p className="bw-meta eu-shop-section__note">Shown from the full catalog.</p>
              <ul className="eu-shop-grid">
                {allFallback.map((p) => (
                  <ProductCard key={p.id} product={p} />
                ))}
              </ul>
            </>
          ) : (
            <CollectionFallback collection={activeCollection}>
              {isShopConfigured()
                ? "The catalog can't be shown here right now. Every piece is still on our Fourthwall store, with the same checkout."
                : `Every piece in ${activeCollection.title} is on our Fourthwall store, with its sizes, details and checkout.`}
            </CollectionFallback>
          ))}
      </section>

      {/* ---- Every collection, always reachable on Fourthwall --------------- */}
      <section className="eu-shop-section" aria-labelledby="eu-shop-rack">
        <div className="eu-shop-rack__head">
          <h2 className="bw-eyebrow" id="eu-shop-rack">
            Browse by collection
          </h2>
          <p className="bw-meta">Each collection in full, on our Fourthwall store.</p>
        </div>
        <ul className="eu-shop-rack">
          {COLLECTIONS.map((c) => (
            <li key={c.handle}>
              <a
                className="eu-shop-rack__item"
                href={c.url}
                target="_blank"
                rel="noreferrer"
                onClick={() =>
                  trackShop("shop_collection_click", { collection: c.handle, url: c.url })
                }
              >
                <span className="eu-shop-rack__label">{c.title}</span>
                <span className="eu-shop-rack__line">{c.blurb}</span>
                {NEW_TAB}
              </a>
            </li>
          ))}
        </ul>
      </section>

      {/* ---- Onward: the rest of the universe ------------------------------ */}
      <section className="eu-shop-outro" aria-labelledby="eu-shop-outro">
        <h2 className="bw-subheading" id="eu-shop-outro">
          Play the beta. Join the list. Support the launch.
        </h2>
        <div className="eu-shop-outro__ctas">
          <a href={BETA_URL} className="bw-btn bw-btn--primary">
            Play the Beta
          </a>
          <Link to="/blog#dispatch" className="bw-btn bw-btn--secondary">
            Join the Dispatch
          </Link>
          <a
            href={SHOP_DOMAIN}
            target="_blank"
            rel="noreferrer"
            className="bw-btn bw-btn--secondary"
            onClick={() => trackShop("shop_collection_click", { collection: "shop-home", url: SHOP_DOMAIN })}
          >
            The full shop
            {NEW_TAB}
          </a>
        </div>
      </section>
    </div>
  );
}

/**
 * One piece, on stone: the image and the name link to its Fourthwall page;
 * the buy link is its own tracked CTA. `feature` sets it larger, with the
 * text beside the plate.
 */
function ProductCard({
  product,
  feature = false,
}: {
  readonly product: ShopProduct;
  readonly feature?: boolean;
}) {
  const typeLabel =
    COLLECTIONS.find((c) => c.handle === product.collection)?.title ?? "Merch";
  const onProduct = (): void =>
    trackShop("shop_product_click", {
      product: product.slug,
      collection: product.collection,
      url: product.url,
    });
  const onBuy = (): void =>
    trackShop("shop_buy_click", {
      product: product.slug,
      collection: product.collection,
      url: product.url,
    });
  const classes = ["eu-shop-card", feature ? "eu-shop-card--feature" : "", product.available ? "" : "is-soldout"]
    .filter(Boolean)
    .join(" ");
  return (
    <li className={classes}>
      {/* The plate repeats the name link for pointer and touch; keyboard users
          reach the name and the buy link, once each. */}
      <a
        className="eu-shop-card__plate"
        href={product.url}
        target="_blank"
        rel="noreferrer"
        onClick={onProduct}
        tabIndex={-1}
        aria-label={product.name}
      >
        <span className="eu-shop-card__stage">
          {product.image !== null ? (
            <img
              src={product.image.url}
              alt={product.name}
              loading="lazy"
              decoding="async"
              width={product.image.width}
              height={product.image.height}
            />
          ) : (
            <span className="eu-shop-card__noart" aria-hidden="true">
              EUPHORIA
            </span>
          )}
        </span>
        {!product.available && (
          <span className="eu-shop-card__badge" aria-hidden="true">
            Sold out
          </span>
        )}
      </a>
      <div className="eu-shop-card__info">
        <p className="eu-shop-card__type">{typeLabel}</p>
        <h3 className="eu-shop-card__name">
          <a href={product.url} target="_blank" rel="noreferrer" onClick={onProduct}>
            {product.name}
          </a>
        </h3>
        {product.blurb !== "" && <p className="eu-shop-card__blurb">{product.blurb}</p>}
        <p className="eu-shop-card__price">
          {product.price !== null ? (
            <>
              {product.compareAtPrice !== null && (
                <s className="eu-shop-card__compare">
                  <span className="bw-sr">Was </span>
                  {formatPrice(product.compareAtPrice)}
                </s>
              )}
              <span>
                {product.compareAtPrice !== null && <span className="bw-sr">Now </span>}
                {formatPrice(product.price)}
              </span>
            </>
          ) : (
            <span className="eu-shop-card__price--none">Price on our store</span>
          )}
          {!product.available && <span className="eu-shop-card__state">Sold out</span>}
        </p>
        <a
          className={feature ? "bw-btn bw-btn--secondary eu-shop-card__buy" : "eu-shop-card__buy"}
          href={product.url}
          target="_blank"
          rel="noreferrer"
          onClick={onBuy}
        >
          {product.available ? "Buy on our store" : "View on our store"}
          <span className="bw-sr">: {product.name}</span>
          {NEW_TAB}
        </a>
      </div>
    </li>
  );
}

/**
 * Graceful degrade: the collection's way onto the hosted shop, set out as a
 * finished panel rather than an apology. One tracked link, as before.
 */
function CollectionFallback({
  collection,
  children,
}: {
  readonly collection: ShopCollection;
  readonly children: ReactNode;
}) {
  return (
    <a
      className="eu-shop-closed"
      href={collection.url}
      target="_blank"
      rel="noreferrer"
      onClick={() =>
        trackShop("shop_collection_click", {
          collection: collection.handle,
          url: collection.url,
        })
      }
    >
      <span className="eu-shop-closed__text">
        <span className="eu-shop-closed__label">On Fourthwall</span>
        <span className="eu-shop-closed__line">{children}</span>
      </span>
      <span className="bw-btn bw-btn--primary eu-shop-closed__cta">
        Shop {collection.title}
        {NEW_TAB}
      </span>
    </a>
  );
}
