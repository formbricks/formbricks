#!/usr/bin/env node
/**
 * Sets up the Q4_26 Stripe catalog (ENG-7577) and the feature keys the feature-access release reads
 * (formbricks/formbricks PR 10424). Safe to run again: it only creates what is missing and only ever
 * ADDS features to products, never removes one. Prices are immutable in Stripe, so a price that
 * exists with other terms is reported as a mismatch and left alone.
 *
 * Dry run by default: it prints what it would do and changes nothing.
 *
 *   STRIPE_SECRET_KEY=sk_test_... node q4-26-catalog.mjs                  # dry run, test mode
 *   STRIPE_SECRET_KEY=sk_test_... node q4-26-catalog.mjs --apply          # apply, test mode
 *   STRIPE_SECRET_KEY=rk_live_... node q4-26-catalog.mjs --live           # dry run, live mode
 *   STRIPE_SECRET_KEY=rk_live_... node q4-26-catalog.mjs --live --apply   # apply, live mode
 *
 * Options:
 *   --apply                       Make the changes. Without it, nothing is written.
 *   --live                        Required to touch a live-mode account. Refuses live without it,
 *                                 and refuses test mode with it, so the flag always says where it runs.
 *   --contract-products=a,b       Attach the `contract` feature to these products (custom deals that
 *                                 sales confirmed). Without it the contract section only reports.
 *   --skip-legacy                 Leave the old products alone (no key backfill).
 *   --rehearsal                   Test mode only. Builds the catalog under throwaway ids
 *                                 (rehearsal_<run>_...) and the tag Q4_26_REHEARSAL, which the app
 *                                 never reads, to exercise every create path. Skips legacy and contracts.
 *   --cleanup-rehearsal           Test mode only. Archives everything earlier rehearsals created.
 *   --refresh-subscriptions       Push added features to existing subscribers now (see below). Without
 *                                 it the step only lists subscribers that are missing a feature.
 *
 * Existing subscribers do NOT get a feature added to their product until their subscription changes or
 * renews (tested on the sandbox, 10 Dec 2026: no change after minutes, nor after a metadata update; a
 * quantity change or a renewal refreshed it). Annual plans would wait up to a year. With
 * --refresh-subscriptions --apply, each such subscription gets its base (licensed) item's quantity
 * raised by one and set back, with proration_behavior "none", so nothing is charged. Run it after the
 * run that adds the features: a dry run cannot see features it has not added yet.
 *
 * Exit code 1 when something needs a person: a mismatched price, a product with the wrong tags, a
 * Pro license link without the optional workspaces, or an error.
 *
 * Needs on a restricted key: Products, Prices, Entitlements (features), Payment Links: write;
 * Billing meters, Subscriptions: read (write with --refresh-subscriptions); Entitlements: read.
 */
import { createRequire } from "node:module";

const require = createRequire(process.env.STRIPE_REQUIRE_FROM ?? import.meta.url);
const Stripe = require("stripe");

// ---------------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------------

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const KNOWN = [
  "apply",
  "live",
  "skip-legacy",
  "rehearsal",
  "cleanup-rehearsal",
  "contract-products",
  "refresh-subscriptions",
  "refresh-products",
  "refresh-rate",
  "refresh-limit",
];
const unknown = args.filter((a) => !KNOWN.includes(a.replace(/^--/, "").split("=")[0]));
if (unknown.length) {
  console.error(`Unknown option(s): ${unknown.join(" ")}`);
  process.exit(2);
}

const APPLY = flag("apply");
const LIVE = flag("live");
const REHEARSAL = flag("rehearsal");
const CLEANUP = flag("cleanup-rehearsal");
const SKIP_LEGACY = flag("skip-legacy") || REHEARSAL;
const REFRESH = flag("refresh-subscriptions");
// Only check subscribers of these products, found through their prices instead of a scan of every
// subscription. Live has over 50,000; scanning them all hits the account's rate limit, which the app
// in production shares.
const REFRESH_PRODUCTS = (option("refresh-products") ?? "").split(",").filter(Boolean);
const CONTRACT_PRODUCTS = (option("contract-products") ?? "").split(",").filter(Boolean);
// Start at most this many subscriptions per second. Each refresh fires two webhooks, and the app's
// handler calls Stripe again for each, all on the account's shared rate limit.
const REFRESH_RATE = Number(option("refresh-rate") ?? 0);
// Only the first N subscriptions found: a pilot before the full run.
const REFRESH_LIMIT = Number(option("refresh-limit") ?? 0);

if (!process.env.STRIPE_SECRET_KEY) {
  console.error("Set STRIPE_SECRET_KEY.");
  process.exit(2);
}
if ((REHEARSAL || CLEANUP) && LIVE) {
  console.error("--rehearsal and --cleanup-rehearsal are test mode only.");
  process.exit(2);
}

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  httpClient: Stripe.createFetchHttpClient(),
  // The refresh runs many requests at once; retries absorb Stripe's 429s.
  maxNetworkRetries: 5,
});

// ---------------------------------------------------------------------------------------------------
// The catalog: what has to exist. Mirrors Cloud: Dev (test mode) as built on 27 Nov 2026, plus
// `brand-kits` on Pro (8 Dec 2026 decision).
// ---------------------------------------------------------------------------------------------------

const RUN = `${Date.now().toString(36)}`;
const NS = REHEARSAL ? `rehearsal_${RUN}_` : "";
const CATALOG = REHEARSAL ? "Q4_26_REHEARSAL" : "Q4_26";
const TAX_CODE = "txcd_10000000"; // SaaS, as on the dev catalog
const RESPONSES_METER_EVENT = "response_created";

/** Every feature key the catalog and the legacy backfill attach. The name is used only on create. */
const FEATURES = {
  "workspace-limit-1": "Workspace Limit 1",
  "responses-included-100": "Responses included 100",
  "responses-included-1000": "Responses included 1000",
  contacts: "Contacts & Segments",
  "hide-branding": "Hide Branding",
  "ai-smart-tools": "AI Smart tools",
  "follow-ups": "Email Follow-ups",
  "custom-links-in-surveys": "Custom Links in Surveys",
  "custom-redirect-url": "Custom Redirect URL",
  "custom-css": "Custom CSS",
  "spam-protection": "Spam Protection",
  "bulk-invite": "Bulk invite",
  "uploads-1gb": "File uploads up to 1 GB",
  "brand-kits": "Brand kits",
  contract: "Contract",
  creatives: "Creatives",
};

const PRODUCTS = [
  {
    id: "q4_26_free",
    name: "Free",
    description: "Formbricks Cloud Free (Q4_26)",
    plan: "free",
    features: ["workspace-limit-1", "responses-included-100"],
  },
  {
    id: "q4_26_pro",
    name: "Pro",
    description: "Formbricks Cloud Pro (Q4_26)",
    plan: "pro",
    features: [
      "workspace-limit-1",
      "responses-included-1000",
      "contacts",
      "hide-branding",
      "ai-smart-tools",
      "follow-ups",
      "custom-links-in-surveys",
      "custom-redirect-url",
      "custom-css",
      "spam-protection",
      "bulk-invite",
      "uploads-1gb",
      "brand-kits",
    ],
  },
  {
    id: "q4_26_pro_workspace",
    name: "Pro: extra workspace",
    description: "One extra workspace on Cloud Pro (Q4_26)",
    plan: "pro",
    features: [],
  },
  {
    id: "q4_26_contract",
    name: "Contract",
    description: "Marks a subscription as a contract (Q4_26)",
    plan: "contract",
    features: ["contract"],
  },
  {
    id: "q4_26_pro_license",
    name: "Pro license",
    description: "Self-hosted Pro license, 2 workspaces (Q4_26)",
    plan: "pro_license",
    features: [],
  },
  {
    id: "q4_26_pro_license_workspace",
    name: "Pro license: extra workspace",
    description: "One extra workspace on the self-hosted Pro license (Q4_26)",
    plan: "pro_license",
    features: [],
  },
];

const licensed = (interval, amount) => ({
  recurring: { interval, usage_type: "licensed" },
  billing_scheme: "per_unit",
  unit_amount: amount,
});

const PRICES = [
  {
    key: "q4_26_free_monthly",
    product: "q4_26_free",
    interval: "monthly",
    kind: "base",
    ...licensed("month", 0),
  },
  {
    key: "q4_26_pro_monthly",
    product: "q4_26_pro",
    interval: "monthly",
    kind: "base",
    ...licensed("month", 7900),
  },
  {
    key: "q4_26_pro_yearly",
    product: "q4_26_pro",
    interval: "yearly",
    kind: "base",
    ...licensed("year", 70800),
  },
  {
    key: "q4_26_pro_responses_monthly",
    product: "q4_26_pro",
    interval: "monthly",
    kind: "responses",
    recurring: { interval: "month", usage_type: "metered", meter: "<responses meter>" },
    billing_scheme: "tiered",
    tiers_mode: "graduated",
    tiers: [
      { up_to: 1000, unit_amount: 0 },
      { up_to: "inf", unit_amount_decimal: "4.9" },
    ],
  },
  {
    key: "q4_26_pro_workspace_monthly",
    product: "q4_26_pro_workspace",
    interval: "monthly",
    kind: "workspaces",
    ...licensed("month", 4900),
  },
  {
    key: "q4_26_pro_workspace_yearly",
    product: "q4_26_pro_workspace",
    interval: "yearly",
    kind: "workspaces",
    ...licensed("year", 58800),
  },
  {
    key: "q4_26_contract_monthly",
    product: "q4_26_contract",
    interval: "monthly",
    kind: "contract",
    ...licensed("month", 0),
  },
  {
    key: "q4_26_contract_yearly",
    product: "q4_26_contract",
    interval: "yearly",
    kind: "contract",
    ...licensed("year", 0),
  },
  {
    key: "q4_26_pro_license_yearly",
    product: "q4_26_pro_license",
    interval: "yearly",
    kind: "license",
    ...licensed("year", 286800),
  },
  {
    key: "q4_26_pro_license_workspace_yearly",
    product: "q4_26_pro_license_workspace",
    interval: "yearly",
    kind: "workspaces",
    ...licensed("year", 142800),
  },
];

/**
 * Keys the feature-access release reads where main read something else. Each rule keeps what an old
 * plan has today (main), so no paying customer loses anything:
 * - 1 GB uploads: main granted them for more than one workspace; the release reads `uploads-1gb`.
 * - brand kits: new in 6.3; old plans that sell custom CSS get them (ENG-7577).
 * - key names: the code reads `ai-smart-tools` and `bulk-invite` only.
 * Creatives were never on Cloud, so they need no backfill.
 */
const LEGACY_RULES = [
  {
    add: "uploads-1gb",
    because: "workspace limit above 1",
    when: (keys) =>
      [...keys].some((k) => /^workspace-limit-(\d+|unlimited)$/.test(k) && k !== "workspace-limit-1"),
  },
  { add: "brand-kits", because: "has custom-css", when: (keys) => keys.has("custom-css") },
  {
    add: "ai-smart-tools",
    because: "has the old key ai-smart-tool",
    when: (keys) => keys.has("ai-smart-tool"),
  },
  {
    add: "bulk-invite",
    because: "has the old key bulk-invite-team",
    when: (keys) => keys.has("bulk-invite-team"),
  },
];

// ---------------------------------------------------------------------------------------------------
// Output and actions
// ---------------------------------------------------------------------------------------------------

const problems = [];
let changes = 0;
const section = (title) => console.log(`\n== ${title}`);
const line = (tag, text) => console.log(`  ${tag.padEnd(8)} ${text}`);
const ok = (text) => line("ok", text);
const problem = (text) => {
  problems.push(text);
  line("PROBLEM", text);
};

/** Runs `fn` when applying; otherwise logs what would run and returns `placeholder`. */
const act = async (tag, text, fn, placeholder) => {
  changes += 1;
  if (!APPLY) {
    line(tag, `${text}  (dry run)`);
    return placeholder;
  }
  const result = await fn();
  line(tag, text);
  return result;
};

/** Every item of a list. autoPagingToArray stops at 10,000, and live has more subscriptions than that. */
const all = async (list) => {
  const items = [];
  for await (const item of list) items.push(item);
  return items;
};

/** Runs `fn` over `items`, `concurrency` at a time. */
const inParallel = async (items, concurrency, fn) => {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
};
const REFRESH_CONCURRENCY = 2;
const productFeatureKeys = async (productId) =>
  new Map(
    (await all(stripe.products.listFeatures(productId, { limit: 100 }))).map((pf) => [
      pf.entitlement_feature.lookup_key,
      pf,
    ])
  );

// ---------------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------------

async function checkAccount() {
  section("Account");
  const account = await stripe.accounts.retrieve().catch(() => null);
  const probe =
    (await stripe.products.list({ limit: 1 })).data[0] ??
    (await stripe.entitlements.features.list({ limit: 1 })).data[0] ??
    (await stripe.prices.list({ limit: 1 })).data[0];
  if (!probe)
    throw new Error("Cannot tell live from test mode: the account has no products, features or prices.");
  const livemode = probe.livemode;
  line("", `${account?.settings?.dashboard?.display_name ?? "(name not readable)"} ${account?.id ?? ""}`);
  line(
    "",
    `${livemode ? "LIVE" : "test"} mode, ${APPLY ? "APPLY" : "dry run"}${REHEARSAL ? ", rehearsal" : ""}`
  );
  if (livemode && !LIVE) throw new Error("This is a live-mode key. Pass --live to run against live.");
  if (!livemode && LIVE) throw new Error("--live was passed, but this key is test mode.");
}

async function ensureFeatures() {
  section("Features");
  const existing = new Map(
    (await all(stripe.entitlements.features.list({ limit: 100 }))).map((f) => [f.lookup_key, f])
  );
  const inactive = await all(stripe.entitlements.features.list({ limit: 100, archived: true })).catch(
    () => []
  );
  for (const f of inactive) if (!existing.has(f.lookup_key)) existing.set(f.lookup_key, f);

  const ids = new Map();
  for (const [key, name] of Object.entries(FEATURES)) {
    const feature = existing.get(key);
    if (!feature) {
      const created = await act(
        "CREATE",
        `feature ${key} ("${name}")`,
        () => stripe.entitlements.features.create({ lookup_key: key, name }),
        { id: `<new feature ${key}>` }
      );
      ids.set(key, created.id);
    } else if (!feature.active) {
      await act("UPDATE", `feature ${key}: reactivate`, () =>
        stripe.entitlements.features.update(feature.id, { active: true })
      );
      ids.set(key, feature.id);
    } else {
      ok(`feature ${key}`);
      ids.set(key, feature.id);
    }
  }
  return ids;
}

async function findResponsesMeter() {
  const meters = await all(stripe.billing.meters.list({ limit: 100, status: "active" }));
  const meter = meters.find((m) => m.event_name === RESPONSES_METER_EVENT);
  if (!meter) throw new Error(`No active billing meter for the event "${RESPONSES_METER_EVENT}".`);
  return meter.id;
}

async function ensureProducts(featureIds) {
  section(`Products (${CATALOG})`);
  for (const spec of PRODUCTS) {
    const id = `${NS}${spec.id}`;
    const metadata = { formbricks_catalog: CATALOG, formbricks_catalog_plan: spec.plan };
    const product = await stripe.products
      .retrieve(id)
      .catch((e) => (e.statusCode === 404 ? null : Promise.reject(e)));

    if (!product) {
      await act("CREATE", `product ${id} "${spec.name}"`, () =>
        stripe.products.create({
          id,
          name: spec.name,
          description: spec.description,
          tax_code: TAX_CODE,
          metadata,
        })
      );
    } else {
      if (!product.active) problem(`product ${id} is archived; reactivate it by hand if that is intended`);
      if (product.metadata.formbricks_plan) {
        problem(
          `product ${id} carries formbricks_plan=${product.metadata.formbricks_plan}; the app would read it as a legacy plan`
        );
      }
      const missing = Object.entries(metadata).filter(([k, v]) => product.metadata[k] !== v);
      const conflicting = missing.filter(
        ([k]) => product.metadata[k] !== undefined && product.metadata[k] !== ""
      );
      if (conflicting.length) {
        problem(
          `product ${id} has ${conflicting.map(([k]) => `${k}=${product.metadata[k]}`).join(", ")}; expected ${conflicting.map(([k, v]) => `${k}=${v}`).join(", ")}`
        );
      } else if (missing.length) {
        await act(
          "UPDATE",
          `product ${id}: add tags ${missing.map(([k, v]) => `${k}=${v}`).join(", ")}`,
          () => stripe.products.update(id, { metadata: Object.fromEntries(missing) })
        );
      } else {
        ok(`product ${id}`);
      }
    }

    const attached = product ? await productFeatureKeys(id) : new Map();
    for (const key of spec.features) {
      if (attached.has(key)) continue;
      await act("ADD", `${id} + feature ${key}`, () =>
        stripe.products.createFeature(id, { entitlement_feature: featureIds.get(key) })
      );
    }
    if (product && spec.features.every((k) => attached.has(k)) && spec.features.length) {
      ok(`${id} has all ${spec.features.length} features`);
    }
    const extra = [...attached.keys()].filter((k) => !spec.features.includes(k));
    if (extra.length) line("note", `${id} also has ${extra.join(", ")} (left as is)`);
  }
}

const sameTiers = (actual, expected) =>
  actual?.length === expected.length &&
  expected.every((t, i) => {
    const a = actual[i];
    const upTo = t.up_to === "inf" ? null : t.up_to;
    const amount = t.unit_amount_decimal ?? String(t.unit_amount);
    return a.up_to === upTo && String(a.unit_amount_decimal ?? a.unit_amount) === amount && !a.flat_amount;
  });

async function ensurePrices(meterId) {
  section("Prices");
  const ids = new Map();
  for (const spec of PRICES) {
    const key = `${NS}${spec.key}`;
    const product = `${NS}${spec.product}`;
    const metadata = {
      formbricks_catalog: CATALOG,
      formbricks_catalog_plan: PRODUCTS.find((p) => p.id === spec.product).plan,
      formbricks_interval: spec.interval,
      formbricks_price_kind: spec.kind,
    };
    const recurring = spec.recurring.meter ? { ...spec.recurring, meter: meterId } : spec.recurring;
    const [price] = (await stripe.prices.list({ lookup_keys: [key], limit: 1, expand: ["data.tiers"] })).data;

    if (!price) {
      const created = await act(
        "CREATE",
        `price ${key} on ${product}`,
        () =>
          stripe.prices.create({
            product,
            lookup_key: key,
            currency: "usd",
            tax_behavior: "exclusive",
            recurring,
            billing_scheme: spec.billing_scheme,
            ...(spec.billing_scheme === "tiered"
              ? { tiers_mode: spec.tiers_mode, tiers: spec.tiers }
              : { unit_amount: spec.unit_amount }),
            metadata,
          }),
        { id: `<new price ${key}>` }
      );
      ids.set(spec.key, created.id);
      continue;
    }
    ids.set(spec.key, price.id);

    const differences = [];
    const productId = typeof price.product === "string" ? price.product : price.product.id;
    if (productId !== product) differences.push(`product ${productId}`);
    if (price.currency !== "usd") differences.push(`currency ${price.currency}`);
    if (price.recurring?.interval !== recurring.interval)
      differences.push(`interval ${price.recurring?.interval}`);
    if (price.recurring?.usage_type !== recurring.usage_type)
      differences.push(`usage ${price.recurring?.usage_type}`);
    if (recurring.meter && price.recurring?.meter !== recurring.meter)
      differences.push(`meter ${price.recurring?.meter}`);
    if (spec.billing_scheme === "tiered") {
      if (price.tiers_mode !== spec.tiers_mode || !sameTiers(price.tiers, spec.tiers))
        differences.push("tiers");
    } else if (price.unit_amount !== spec.unit_amount) {
      differences.push(`amount ${price.unit_amount}`);
    }
    if (!price.active) differences.push("archived");
    if (differences.length) {
      problem(
        `price ${key} (${price.id}) differs: ${differences.join(", ")}. Prices cannot be edited; decide by hand.`
      );
      continue;
    }

    const missingTags = Object.entries(metadata).filter(([k, v]) => price.metadata[k] !== v);
    if (missingTags.length) {
      await act(
        "UPDATE",
        `price ${key}: set tags ${missingTags.map(([k, v]) => `${k}=${v}`).join(", ")}`,
        () => stripe.prices.update(price.id, { metadata: Object.fromEntries(missingTags) })
      );
    } else {
      ok(`price ${key}`);
    }
  }
  return ids;
}

async function ensureProLicenseLink(priceIds) {
  section("Pro license payment link");
  const links = await all(stripe.paymentLinks.list({ limit: 100, active: true }));
  const link = links.find(
    (l) => l.metadata.formbricks_catalog === CATALOG && l.metadata.formbricks_catalog_plan === "pro_license"
  );
  const workspacePrice = priceIds.get("q4_26_pro_license_workspace_yearly");
  if (link) {
    // Stripe leaves `optional_items` out of a payment link unless it is asked for.
    const { optional_items: optionalItems } = await stripe.paymentLinks.retrieve(link.id, {
      expand: ["optional_items"],
    });
    const hasWorkspaces = (optionalItems ?? []).some((i) => i.price === workspacePrice);
    if (hasWorkspaces) ok(`link ${link.url}`);
    else
      problem(
        `link ${link.url} exists without the optional extra workspaces; add them in the Dashboard or archive the link and run again`
      );
    return;
  }
  const metadata = { formbricks_catalog: CATALOG, formbricks_catalog_plan: "pro_license" };
  const created = await act(
    "CREATE",
    "payment link: Pro license, with 1 to 50 extra workspaces as an optional item",
    () =>
      stripe.paymentLinks.create({
        line_items: [{ price: priceIds.get("q4_26_pro_license_yearly"), quantity: 1 }],
        optional_items: [
          {
            price: workspacePrice,
            quantity: 1,
            adjustable_quantity: { enabled: true, minimum: 1, maximum: 50 },
          },
        ],
        metadata,
        subscription_data: { metadata },
      }),
    null
  );
  if (created) line("", `→ ${created.url}`);
}

async function backfillLegacy(featureIds) {
  section("Legacy products: feature keys the release reads (add only)");
  const products = await all(stripe.products.list({ limit: 100, active: true }));
  const legacy = products.filter((p) => p.metadata.formbricks_plan && !p.metadata.formbricks_catalog);
  if (!legacy.length) line("", "no active product tagged formbricks_plan");
  for (const product of legacy) {
    const keys = await productFeatureKeys(product.id);
    const keySet = new Set(keys.keys());
    const adds = LEGACY_RULES.filter((r) => r.when(keySet) && !keySet.has(r.add));
    const label = `${product.id} "${product.name}" (formbricks_plan=${product.metadata.formbricks_plan})`;
    if (!adds.length) {
      ok(`${label}: nothing to add`);
      continue;
    }
    for (const rule of adds) {
      await act("ADD", `${label} + ${rule.add}  [${rule.because}]`, () =>
        stripe.products.createFeature(product.id, { entitlement_feature: featureIds.get(rule.add) })
      );
    }
  }
}

async function activeSubscriptionCount(productId) {
  const prices = await all(stripe.prices.list({ product: productId, limit: 100 }));
  let count = 0;
  // One-time prices cannot carry subscriptions, and Stripe rejects them as a subscription filter.
  for (const price of prices.filter((p) => p.type === "recurring")) {
    for (const status of ["active", "trialing", "past_due"]) {
      count += (await all(stripe.subscriptions.list({ price: price.id, status, limit: 100 }))).length;
    }
  }
  return count;
}

async function contracts(featureIds) {
  section("Contracts");
  const products = await all(stripe.products.list({ limit: 100, active: true }));
  const custom = products.filter((p) => p.metadata.formbricks_plan === "custom");
  line(
    "",
    "Products tagged formbricks_plan=custom. Sales confirms which are real deals; only those get `contract`."
  );
  for (const product of custom) {
    const hasContract = (await productFeatureKeys(product.id)).has("contract");
    const subs = await activeSubscriptionCount(product.id);
    line(hasContract ? "contract" : "-", `${product.id} "${product.name}": ${subs} active subscription(s)`);
  }
  for (const id of CONTRACT_PRODUCTS) {
    const product = await stripe.products.retrieve(id).catch(() => null);
    if (!product) {
      problem(`--contract-products: ${id} not found`);
      continue;
    }
    if ((await productFeatureKeys(id)).has("contract")) {
      ok(`${id} already carries contract`);
      continue;
    }
    await act("ADD", `${id} "${product.name}" + contract`, () =>
      stripe.products.createFeature(id, { entitlement_feature: featureIds.get("contract") })
    );
  }
}

const SUBSCRIBED = ["active", "trialing", "past_due"];
const isFormbricksProduct = (product) =>
  Boolean(product.metadata.formbricks_plan || product.metadata.formbricks_catalog);

/** The item to nudge: a licensed (not metered) item, preferring the plan's base price. */
const refreshItem = (subscription) => {
  const licensedItems = subscription.items.data.filter((i) => i.price.recurring?.usage_type !== "metered");
  return (
    licensedItems.find((i) => i.price.metadata.formbricks_price_kind === "base") ??
    licensedItems.find(
      (i) => !["workspaces", "responses"].includes(i.price.metadata.formbricks_price_kind)
    ) ??
    null
  );
};

async function refreshSubscriptions() {
  section("Existing subscribers: features on their product they do not hold yet");
  line("", "Stripe only applies a product's new features on a subscription change or renewal.");
  const featureCache = new Map();
  const featuresOf = async (productId) => {
    if (!featureCache.has(productId))
      featureCache.set(productId, new Set((await productFeatureKeys(productId)).keys()));
    return featureCache.get(productId);
  };
  const productCache = new Map();
  const productOf = async (productId) => {
    if (!productCache.has(productId)) productCache.set(productId, await stripe.products.retrieve(productId));
    return productCache.get(productId);
  };

  let stale = 0;
  let checked = 0;
  let refreshed = 0;
  const subscriptions = [];
  if (REFRESH_PRODUCTS.length) {
    const seen = new Set();
    for (const productId of REFRESH_PRODUCTS) {
      const product = await productOf(productId);
      const prices = (await all(stripe.prices.list({ product: productId, limit: 100 }))).filter(
        (p) => p.type === "recurring"
      );
      let count = 0;
      for (const price of prices) {
        for (const status of SUBSCRIBED) {
          for (const subscription of await all(
            stripe.subscriptions.list({ price: price.id, status, limit: 100 })
          )) {
            if (seen.has(subscription.id)) continue;
            seen.add(subscription.id);
            subscriptions.push({ status, subscription });
            count += 1;
          }
        }
      }
      line("", `${productId} "${product.name}": ${count} subscription(s)`);
    }
  } else {
    for (const status of SUBSCRIBED) {
      for (const subscription of await all(stripe.subscriptions.list({ status, limit: 100 }))) {
        subscriptions.push({ status, subscription });
      }
    }
  }
  if (REFRESH_LIMIT > 0) subscriptions.splice(REFRESH_LIMIT);
  line(
    "",
    `${subscriptions.length} subscription(s) to check, ${REFRESH_CONCURRENCY} at a time` +
      (REFRESH_RATE > 0 ? `, at most ${REFRESH_RATE}/s` : "")
  );

  let nextSlot = Date.now();
  const pace = async () => {
    if (!(REFRESH_RATE > 0)) return;
    const now = Date.now();
    const wait = nextSlot - now;
    nextSlot = Math.max(now, nextSlot) + 1000 / REFRESH_RATE;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  };
  let done = 0;
  const startedAt = Date.now();

  // Checked by a later dry run (`0 missing a feature`), not here: Stripe applies the change a few
  // seconds after the update, and waiting for each subscription would take hours on live.
  const refresh = async ({ status, subscription }) => {
    const products = [...new Set(subscription.items.data.map((i) => i.price.product))];
    const ours = [];
    for (const id of products) if (isFormbricksProduct(await productOf(id))) ours.push(id);
    if (!ours.length) return;
    checked += 1;
    const expected = new Set();
    for (const id of ours) for (const key of await featuresOf(id)) expected.add(key);
    const held = new Set(
      (
        await all(
          stripe.entitlements.activeEntitlements.list({ customer: subscription.customer, limit: 100 })
        )
      ).map((e) => e.lookup_key)
    );
    const missing = [...expected].filter((k) => !held.has(k)).sort();
    if (!missing.length) return;
    stale += 1;
    const label = `${subscription.id} (${status}, ${ours.map((id) => productCache.get(id).name).join(" + ")}) lacks ${missing.join(", ")}`;
    const item = refreshItem(subscription);
    if (!REFRESH) {
      line("STALE", `${label}${item ? "" : "  [only metered items: needs renewal]"}`);
      return;
    }
    if (!item) {
      problem(`${label}: only metered items, cannot refresh; it updates at renewal`);
      return;
    }
    const quantity = item.quantity ?? 1;
    const update = (q) =>
      stripe.subscriptions.update(subscription.id, {
        items: [{ id: item.id, quantity: q }],
        proration_behavior: "none",
      });
    await act(
      "REFRESH",
      `${label}: item ${item.id} quantity ${quantity} -> ${quantity + 1} -> ${quantity}`,
      async () => {
        await update(quantity + 1);
        // Never leave a customer on the raised quantity: they would be billed for it at renewal.
        for (let attempt = 1; ; attempt += 1) {
          try {
            await update(quantity);
            break;
          } catch (error) {
            if (attempt >= 5) {
              throw new Error(
                `QUANTITY LEFT AT ${quantity + 1} on item ${item.id}, set it back to ${quantity}: ${error.message}`
              );
            }
            await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
          }
        }
        refreshed += 1;
      }
    );
  };

  await inParallel(subscriptions, REFRESH_CONCURRENCY, async (entry) => {
    await pace();
    try {
      await refresh(entry);
    } catch (error) {
      problem(`${entry.subscription.id}: ${error.message}`);
    }
    done += 1;
    if (done % 1000 === 0) {
      const minutes = Math.round((Date.now() - startedAt) / 60000);
      line(
        "",
        `progress: ${done}/${subscriptions.length} after ${minutes} min, ${refreshed} refreshed, ${problems.length} problem(s)`
      );
    }
  });
  line(
    "",
    `${checked} Formbricks subscription(s) checked, ${stale} missing a feature${APPLY && REFRESH ? `, ${refreshed} refreshed` : ""}`
  );
  if (stale && !REFRESH)
    line("", "Run with --refresh-subscriptions --apply to push them now, or they update at renewal.");
}

async function cleanupRehearsal() {
  section("Cleanup: archive rehearsal objects");
  const products = (await all(stripe.products.list({ limit: 100, active: true }))).filter(
    (p) => p.metadata.formbricks_catalog === "Q4_26_REHEARSAL"
  );
  const links = (await all(stripe.paymentLinks.list({ limit: 100, active: true }))).filter(
    (l) => l.metadata.formbricks_catalog === "Q4_26_REHEARSAL"
  );
  for (const link of links) {
    await act("ARCHIVE", `payment link ${link.id}`, () =>
      stripe.paymentLinks.update(link.id, { active: false })
    );
  }
  for (const product of products) {
    for (const price of await all(stripe.prices.list({ product: product.id, active: true, limit: 100 }))) {
      await act("ARCHIVE", `price ${price.lookup_key ?? price.id}`, () =>
        stripe.prices.update(price.id, { active: false })
      );
    }
    await act("ARCHIVE", `product ${product.id}`, () =>
      stripe.products.update(product.id, { active: false })
    );
  }
  if (!products.length && !links.length) ok("nothing to archive");
}

// ---------------------------------------------------------------------------------------------------

try {
  await checkAccount();
  if (CLEANUP) {
    await cleanupRehearsal();
  } else {
    const featureIds = await ensureFeatures();
    const meterId = await findResponsesMeter();
    await ensureProducts(featureIds);
    const priceIds = await ensurePrices(meterId);
    await ensureProLicenseLink(priceIds);
    if (!SKIP_LEGACY) await backfillLegacy(featureIds);
    // The contract report counts every custom subscriber (over 40,000 on live); skip it on a targeted refresh.
    if (!REHEARSAL && !REFRESH_PRODUCTS.length) await contracts(featureIds);
    if (!REHEARSAL) await refreshSubscriptions();
  }
} catch (error) {
  problems.push(error.message);
  console.error(`\nERROR: ${error.message}`);
}

section("Summary");
line("", `${changes} change(s) ${APPLY ? "made" : "would be made"}`);
line("", `${problems.length} problem(s) for a person${problems.length ? ":" : ""}`);
for (const p of problems) line("", `- ${p}`);
process.exit(problems.length ? 1 : 0);
