import type { MigrationScript } from "../../src/scripts/migration-runner";

type TMigrationTx = {
  $executeRaw: (query: TemplateStringsArray, ...values: readonly unknown[]) => Promise<number>;
};

/**
 * A workflow's Send email step stores the brand kit its email is sent in (ADR 0097). Every existing step
 * gets its workspace's Workspace default kit, in each draft (`Workflow.definition`) and in every published
 * version (`WorkflowVersion.definition`), so a step sends in the look its workspace's surveys start with.
 *
 * Idempotent: only steps without a `brandKitId` (absent or JSON null) are written, so a second run, or a
 * step saved since with a kit, changes nothing. Every workspace has a default kit (`defaultBrandKitId` is
 * NOT NULL), so no step is left out; a definition whose `nodes` is not an array is skipped. Steps of other
 * types and the rest of the definition stay as they are, in order. `updated_at` is not touched: this is not
 * an edit an open workflow editor should be refused for; a save from an editor of the previous release
 * that drops the field gets the Workspace default kit again from the server, and a run of a step without
 * one sends in the Workspace default kit. One statement per table inside the runner's transaction; the work
 * stays in PostgreSQL, and only rows with such a step are rewritten. No-op on a fresh database.
 */
export const backfillSendEmailStepBrandKit: MigrationScript = {
  type: "data",
  id: "mrxoqhshnskcqp162shk91l9",
  name: "20261210100200_backfill_send_email_step_brand_kit",
  run: async ({ tx }) => {
    const migrationTx = tx as unknown as TMigrationTx;

    const workflowsUpdated = await migrationTx.$executeRaw`
      UPDATE "Workflow" w
      SET "definition" = jsonb_set(
        w."definition",
        '{nodes}',
        (
          SELECT jsonb_agg(
            CASE
              WHEN n."node"->>'type' = 'action'
                AND n."node"->>'actionType' = 'send_email'
                AND jsonb_typeof(n."node"->'config') = 'object'
                AND (n."node"->'config'->'brandKitId' IS NULL OR n."node"->'config'->'brandKitId' = 'null'::jsonb)
              THEN jsonb_set(n."node", '{config,brandKitId}', to_jsonb(ws."defaultBrandKitId"))
              ELSE n."node"
            END
            ORDER BY n."position"
          )
          FROM jsonb_array_elements(w."definition"->'nodes') WITH ORDINALITY AS n("node", "position")
        )
      )
      FROM "Workspace" ws
      WHERE ws."id" = w."workspaceId"
        AND jsonb_typeof(w."definition"->'nodes') = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(w."definition"->'nodes') AS e("node")
          WHERE e."node"->>'type' = 'action'
            AND e."node"->>'actionType' = 'send_email'
            AND jsonb_typeof(e."node"->'config') = 'object'
            AND (e."node"->'config'->'brandKitId' IS NULL OR e."node"->'config'->'brandKitId' = 'null'::jsonb)
        )
    `;

    const versionsUpdated = await migrationTx.$executeRaw`
      UPDATE "WorkflowVersion" v
      SET "definition" = jsonb_set(
        v."definition",
        '{nodes}',
        (
          SELECT jsonb_agg(
            CASE
              WHEN n."node"->>'type' = 'action'
                AND n."node"->>'actionType' = 'send_email'
                AND jsonb_typeof(n."node"->'config') = 'object'
                AND (n."node"->'config'->'brandKitId' IS NULL OR n."node"->'config'->'brandKitId' = 'null'::jsonb)
              THEN jsonb_set(n."node", '{config,brandKitId}', to_jsonb(ws."defaultBrandKitId"))
              ELSE n."node"
            END
            ORDER BY n."position"
          )
          FROM jsonb_array_elements(v."definition"->'nodes') WITH ORDINALITY AS n("node", "position")
        )
      )
      FROM "Workspace" ws
      WHERE ws."id" = v."workspaceId"
        AND jsonb_typeof(v."definition"->'nodes') = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(v."definition"->'nodes') AS e("node")
          WHERE e."node"->>'type' = 'action'
            AND e."node"->>'actionType' = 'send_email'
            AND jsonb_typeof(e."node"->'config') = 'object'
            AND (e."node"->'config'->'brandKitId' IS NULL OR e."node"->'config'->'brandKitId' = 'null'::jsonb)
        )
    `;

    console.log(
      `Send email step brand kit backfill: ${JSON.stringify({
        workflowsUpdated: Number(workflowsUpdated),
        versionsUpdated: Number(versionsUpdated),
      })}`
    );
  },
};
