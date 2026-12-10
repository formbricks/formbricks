import type { MigrationScript } from "../../src/scripts/migration-runner";

/**
 * Follow-ups and the link-survey verification email of existing customers keep Formbricks' look (ADR 0098
 * update): their respondents know that email. Every brand kit that exists at the upgrade gets
 * `email.styleSurveyEmails: false` (its email object created when it has none), so its survey emails send as
 * before email styles until an owner switches the style on in the kit's Email tab. Kits created afterwards
 * name no choice, which is on. Workflow Send email steps always use the style.
 *
 * Idempotent: only kits whose email style doesn't name the key are written, so a second run, or a kit whose
 * owner switched the style on since, changes nothing. One statement inside the runner's transaction, bounded
 * by the organizations' kits (at most 100 each); no-op on a fresh database. `updated_at` is not touched: this
 * is not an edit an open kit editor should be refused for.
 */
export const keepClassicSurveyEmails: MigrationScript = {
  type: "data",
  id: "dhnnulae9qmn3qkgr790fhk6",
  name: "20261210100300_keep_classic_survey_emails",
  run: async ({ tx }) => {
    const migrationTx = tx as unknown as {
      $executeRaw: (query: TemplateStringsArray, ...values: readonly unknown[]) => Promise<number>;
    };

    const updated = await migrationTx.$executeRaw`
      UPDATE "BrandKit"
      SET "email" = COALESCE("email", '{}'::jsonb) || '{"styleSurveyEmails": false}'::jsonb
      WHERE "email" -> 'styleSurveyEmails' IS NULL
    `;

    console.log(`Keep classic survey emails: ${JSON.stringify({ kitsUpdated: Number(updated) })}`);
  },
};
