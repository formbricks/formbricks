# Runbook — Set up the Q4_26 Stripe catalog on prod (ENG-7577)

Internal ops runbook. Creates the Q4_26 catalog in live Stripe and adds the feature keys the
feature-access release reads (formbricks/formbricks PR 10424), with `scripts/q4-26-catalog.mjs`. This
branch is not merged: the script is run once, by hand.

## When

**Before deploying the release that contains PR 10424**, on the same day. Not after:

- The new app reads keys that legacy products don't carry yet (`uploads-1gb`, `brand-kits`,
  `ai-smart-tools`, `bulk-invite`). Until the script adds them and refreshes the subscriptions, paying
  customers on old plans see those features as upsells or hidden.
- The new pricing page sells Free, Pro, the workspace add-on and the Pro license from the Q4_26 catalog.
  Without it there is nothing to check out against.

Running it early is safe: the app in production today ignores every Q4_26 object (no matching
`formbricks_plan` lookup), and the added keys gate nothing in it.

## What it does

- Creates the Q4_26 products, prices, meters' prices, features and the Pro license payment link, tagged
  `formbricks_catalog=Q4_26`. Only creates what is missing; an existing price with other terms is
  reported as a mismatch and left alone.
- Adds the release's feature keys to legacy products, by rule: `uploads-1gb` where the plan has more
  than one workspace, `brand-kits` where it has `custom-css`, and the renamed `ai-smart-tools` and
  `bulk-invite`. It only adds features, never removes one.
- With `--contract-products=…`, attaches `contract` to the custom-deal products sales confirmed.
- With `--refresh-subscriptions --apply`, pushes the added features to existing subscribers. Stripe
  applies a product's new features only at a subscription's next change or renewal, so the script raises
  each affected subscription's base item quantity by one and sets it back, with
  `proration_behavior: none`. Nothing is charged.

Exit code 1 means something needs a person: a mismatched price, a product with the wrong tags, a Pro
license link without the optional workspaces, or an error. Read the `problem` lines.

## Key

Create a **restricted live key** for this run and delete it afterwards. It needs:

| Resource                               | Access |
| -------------------------------------- | ------ |
| Products, Prices                       | Write  |
| Entitlements (features)                | Write  |
| Payment Links                          | Write  |
| Subscriptions                          | Write  |
| Billing meters                         | Read   |
| Entitlements (active entitlements)     | Read   |

## Steps

Run from `apps/web`, so `stripe` resolves from its `node_modules`.

1. Dry run. Read every line; nothing is written.

   ```bash
   STRIPE_SECRET_KEY=rk_live_... node modules/ee/billing/scripts/q4-26-catalog.mjs --live
   ```

2. Apply the catalog and the legacy keys. Add `--contract-products=prod_a,prod_b` if sales confirmed
   custom deals.

   ```bash
   STRIPE_SECRET_KEY=rk_live_... node modules/ee/billing/scripts/q4-26-catalog.mjs --live --apply
   ```

3. Refresh existing subscribers. It must run after step 2: a dry run can't see features it hasn't added
   yet.

   ```bash
   STRIPE_SECRET_KEY=rk_live_... node modules/ee/billing/scripts/q4-26-catalog.mjs --live --refresh-subscriptions --apply
   ```

4. Check: run step 1 again. It should report `0 change(s)` and `0 missing a feature`.
5. Deploy the release.
6. Delete the restricted key.

## Tested

On the Stripe sandbox, 10–11 Dec 2026: a rehearsal built and archived the whole catalog under throwaway
ids; the real run created the catalog; the refresh fixed 25 of 79 subscriptions, and a second run found
none missing.
