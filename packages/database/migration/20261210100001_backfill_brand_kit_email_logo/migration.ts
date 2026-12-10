import type { MigrationScript } from "../../src/scripts/migration-runner";

/**
 * Brand kits store an email style (20261210100000, ADR 0098), and respondent emails stop reading the
 * organization's email logo (`Organization.whitelabel`). Every kit's email style starts empty, so it follows
 * its survey style, except the logo: an organization with its own email logo gives it to every kit as the
 * kit's own email logo, and one that removed its email logo (`hideLogo`) gives every kit "none". A removal
 * wins over a stored URL, as it did in the email. The previous endpoint stored a URL as sent, surrounding
 * whitespace included (`new URL` accepts it), so the URL is trimmed first and carried over trimmed. A URL
 * the app would not store (not a storage path or an http(s) URL) is left out, so those kits follow their
 * survey logo.
 *
 * Idempotent: only kits without an email style are written, so a second run, or a kit an owner styled since,
 * changes nothing. `Organization.whitelabel` stays as it is. One statement inside the runner's transaction,
 * bounded by the organizations' kits (at most 100 each); no-op on a fresh database. `updated_at` is not
 * touched: this is not an edit an open kit editor should be refused for.
 */
export const backfillBrandKitEmailLogo: MigrationScript = {
  type: "data",
  id: "6n5xhpwm8xrpggpgwhnt817v",
  name: "20261210100001_backfill_brand_kit_email_logo",
  run: async ({ tx }) => {
    const migrationTx = tx as unknown as {
      $executeRaw: (query: TemplateStringsArray, ...values: readonly unknown[]) => Promise<number>;
    };

    const updated = await migrationTx.$executeRaw`
      UPDATE "BrandKit" k
      SET "email" = jsonb_build_object('logo', o."logo")
      FROM (
        SELECT "id",
          CASE
            WHEN "hideLogo" THEN jsonb_build_object('type', 'none')
            ELSE jsonb_build_object('type', 'custom', 'url', "logoUrl")
          END AS "logo"
        FROM (
          SELECT "id",
            "whitelabel"->'hideLogo' = 'true'::jsonb AS "hideLogo",
            CASE WHEN jsonb_typeof("whitelabel"->'logoUrl') = 'string'
              THEN regexp_replace("whitelabel"->>'logoUrl', '^[[:space:]]+|[[:space:]]+$', '', 'g')
            END AS "logoUrl"
          FROM "Organization"
        ) w
        WHERE "hideLogo"
          OR (
            "logoUrl" IS NOT NULL
            AND length("logoUrl") <= 4096
            AND ("logoUrl" LIKE '/storage/%' OR "logoUrl" ~* '^https?://')
          )
      ) o
      WHERE k."organizationId" = o."id" AND k."email" IS NULL
    `;

    console.log(`Brand kit email logo backfill: ${JSON.stringify({ kitsUpdated: Number(updated) })}`);
  },
};
