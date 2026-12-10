import "server-only";
import { Prisma } from "@formbricks/database/prisma";
import { BRAND_KIT_IN_USE_WORKFLOWS_LIMIT } from "../types";

/**
 * Which workflows use a brand kit (ADR 0097). A workflow uses a kit when its draft (`Workflow.definition`)
 * or its live version (the highest `WorkflowVersion` of an enabled workflow) has a Send email step whose
 * `config.brandKitId` is the kit. An archived workflow uses none. A step without a `brandKitId` (written by
 * an older pod during a rolling upgrade) uses none.
 *
 * Usage is read from the definitions with JSONB, one statement per question for the whole organization,
 * never a loop over workflows: the organization's workspaces through `Workspace(organizationId, name)`,
 * their workflows through `Workflow(workspaceId, status)`, and each enabled workflow's live version through
 * `WorkflowVersion(workflowId, version)` (one backward index step). There is no index on the JSON: each
 * non-archived workflow's draft and live version are unnested, at most `WORKFLOW_LIMITS.maxSteps` steps
 * each, so the cost grows with the organization's workflow count.
 */

/** What a usage read can run on: the global client or a transaction. */
type TRawClient = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw">;

/** The nodes of a definition, or none when it has no node array (a definition stored before a fix). */
const nodesOf = (definition: Prisma.Sql) =>
  Prisma.sql`jsonb_array_elements(CASE WHEN jsonb_typeof(${definition}->'nodes') = 'array' THEN ${definition}->'nodes' ELSE '[]'::jsonb END)`;

/** A Send email step on one of `brandKitIds` (on any kit when left out), for a node aliased `n."node"`. */
const isSendEmailStepOn = (brandKitIds?: ReadonlyArray<string>) => Prisma.sql`
  n."node"->>'type' = 'action'
  AND n."node"->>'actionType' = 'send_email'
  AND ${
    brandKitIds
      ? Prisma.sql`n."node"->'config'->>'brandKitId' IN (${Prisma.join(brandKitIds)})`
      : Prisma.sql`n."node"->'config'->>'brandKitId' IS NOT NULL`
  }
`;

const inWorkspaces = (column: Prisma.Sql, workspaceIds: ReadonlyArray<string> | undefined) =>
  workspaceIds ? Prisma.sql`AND ${column} IN (${Prisma.join(workspaceIds)})` : Prisma.empty;

/**
 * One row per (workflow, kit) in use: `workflowId`, `workspaceId`, `brandKitId`, for `brandKitIds` (every
 * kit when left out). `workspaceIds`, when given, must not be empty and limits it to those workspaces.
 */
const workflowKitUses = ({
  organizationId,
  brandKitIds,
  workspaceIds,
}: {
  organizationId: string;
  brandKitIds?: ReadonlyArray<string>;
  workspaceIds?: ReadonlyArray<string>;
}) => Prisma.sql`
  SELECT w."id" AS "workflowId", w."workspaceId", n."node"->'config'->>'brandKitId' AS "brandKitId"
  FROM "Workflow" w
  JOIN "Workspace" ws ON ws."id" = w."workspaceId"
  CROSS JOIN LATERAL ${nodesOf(Prisma.sql`w."definition"`)} AS n("node")
  WHERE ws."organizationId" = ${organizationId}
    AND w."status" <> 'archived'
    ${inWorkspaces(Prisma.sql`w."workspaceId"`, workspaceIds)}
    AND ${isSendEmailStepOn(brandKitIds)}
  UNION
  SELECT w."id", w."workspaceId", n."node"->'config'->>'brandKitId'
  FROM "Workflow" w
  JOIN "Workspace" ws ON ws."id" = w."workspaceId"
  CROSS JOIN LATERAL (
    SELECT v."definition" FROM "WorkflowVersion" v
    WHERE v."workflowId" = w."id"
    ORDER BY v."version" DESC
    LIMIT 1
  ) AS live
  CROSS JOIN LATERAL ${nodesOf(Prisma.sql`live."definition"`)} AS n("node")
  WHERE ws."organizationId" = ${organizationId}
    AND w."status" = 'enabled'
    ${inWorkspaces(Prisma.sql`w."workspaceId"`, workspaceIds)}
    AND ${isSendEmailStepOn(brandKitIds)}
`;

/**
 * How many workflows use each of `brandKitIds` (each of the organization's kits when left out), one query
 * for the organization. A kit none uses is absent.
 */
export const countBrandKitWorkflows = async (
  db: TRawClient,
  organizationId: string,
  brandKitIds?: ReadonlyArray<string>
): Promise<ReadonlyMap<string, number>> => {
  if (brandKitIds?.length === 0) return new Map();
  const rows = await db.$queryRaw<{ brandKitId: string; count: number }[]>`
    SELECT u."brandKitId", COUNT(DISTINCT u."workflowId")::int AS "count"
    FROM (${workflowKitUses({ organizationId, brandKitIds })}) u
    GROUP BY u."brandKitId"
  `;
  return new Map(rows.map(({ brandKitId, count }) => [brandKitId, count]));
};

/** How many workflows of each workspace use the kit, for the kit editor's Settings tab. */
export const countBrandKitWorkflowsByWorkspace = async (
  db: TRawClient,
  organizationId: string,
  brandKitId: string
): Promise<ReadonlyMap<string, number>> => {
  const rows = await db.$queryRaw<{ workspaceId: string; count: number }[]>`
    SELECT u."workspaceId", COUNT(DISTINCT u."workflowId")::int AS "count"
    FROM (${workflowKitUses({ organizationId, brandKitIds: [brandKitId] })}) u
    GROUP BY u."workspaceId"
  `;
  return new Map(rows.map(({ workspaceId, count }) => [workspaceId, count]));
};

export type TBrandKitWorkflowUsage = {
  workflows: { id: string; name: string; workspaceId: string; workspaceName: string }[];
  workflowCount: number;
};

/**
 * The workflows that use the kit, in every workspace or only in `workspaceIds`: the first
 * `BRAND_KIT_IN_USE_WORKFLOWS_LIMIT` by name, and how many there are.
 */
export const readWorkflowUsage = async (
  db: TRawClient,
  {
    organizationId,
    brandKitId,
    workspaceIds,
  }: { organizationId: string; brandKitId: string; workspaceIds?: ReadonlyArray<string> }
): Promise<TBrandKitWorkflowUsage> => {
  if (workspaceIds?.length === 0) return { workflows: [], workflowCount: 0 };
  // The window count runs before the LIMIT, so it counts every workflow, not just the named ones.
  const rows = await db.$queryRaw<
    { id: string; name: string; workspaceId: string; workspaceName: string; total: number }[]
  >`
    SELECT w."id", w."name", ws."id" AS "workspaceId", ws."name" AS "workspaceName",
      COUNT(*) OVER ()::int AS "total"
    FROM (
      SELECT DISTINCT u."workflowId"
      FROM (${workflowKitUses({ organizationId, brandKitIds: [brandKitId], workspaceIds })}) u
    ) used
    JOIN "Workflow" w ON w."id" = used."workflowId"
    JOIN "Workspace" ws ON ws."id" = w."workspaceId"
    ORDER BY w."name" ASC, w."id" ASC
    LIMIT ${BRAND_KIT_IN_USE_WORKFLOWS_LIMIT}
  `;
  return {
    workflows: rows.map(({ id, name, workspaceId, workspaceName }) => ({
      id,
      name,
      workspaceId,
      workspaceName,
    })),
    workflowCount: rows[0]?.total ?? 0,
  };
};

/** The node array of a definition with every Send email step on `fromKitId` moved to `toKitId`. */
const rewrittenNodes = (definition: Prisma.Sql, fromKitId: string, toKitId: Prisma.Sql) => Prisma.sql`
  (
    SELECT jsonb_agg(
      CASE WHEN ${isSendEmailStepOn([fromKitId])}
        THEN jsonb_set(n."node", '{config,brandKitId}', to_jsonb(${toKitId}))
        ELSE n."node"
      END
      ORDER BY n."position"
    )
    FROM jsonb_array_elements(${definition}->'nodes') WITH ORDINALITY AS n("node", "position")
  )
`;

const hasStepOn = (definition: Prisma.Sql, brandKitId: string) => Prisma.sql`
  jsonb_typeof(${definition}->'nodes') = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(${definition}->'nodes') AS n("node")
    WHERE ${isSendEmailStepOn([brandKitId])}
  )
`;

/**
 * Move every Send email step on `brandKitId` to `toBrandKitId`, or, when it is `null`, to the Workspace
 * default kit of the step's workspace: in drafts and in every version, of workflows of every status
 * (archived ones too), in the organization's workspaces or only in `workspaceIds`. Call it in the
 * transaction of the delete or narrowing that leaves those steps on a kit they can't use, after its
 * usage check. Each workflow whose draft is rewritten moves its `updatedAt` on, past its old value, so an
 * editor that read the workflow before is refused with a conflict instead of saving the old kit back.
 * Versions are snapshots no editor writes, so their rewrite moves nothing. Two statements, whatever the
 * count. Answers the workflows rewritten (draft or version) and their workspaces.
 */
export const moveWorkflowSteps = async (
  tx: TRawClient,
  {
    organizationId,
    brandKitId,
    toBrandKitId,
    workspaceIds,
  }: {
    organizationId: string;
    brandKitId: string;
    toBrandKitId: string | null;
    workspaceIds?: ReadonlyArray<string>;
  }
): Promise<{ workflowIds: string[]; workspaceIds: string[] }> => {
  if (workspaceIds?.length === 0) return { workflowIds: [], workspaceIds: [] };
  const toKitId = Prisma.sql`COALESCE(${toBrandKitId}::text, ws."defaultBrandKitId")`;
  const now = new Date();
  const [drafts, versions] = await Promise.all([
    tx.$queryRaw<{ id: string; workspaceId: string }[]>`
      UPDATE "Workflow" w
      SET "definition" = jsonb_set(
            w."definition", '{nodes}', ${rewrittenNodes(Prisma.sql`w."definition"`, brandKitId, toKitId)}
          ),
          "updated_at" = GREATEST(${now}, w."updated_at" + interval '1 millisecond')
      FROM "Workspace" ws
      WHERE ws."id" = w."workspaceId"
        AND ws."organizationId" = ${organizationId}
        ${inWorkspaces(Prisma.sql`w."workspaceId"`, workspaceIds)}
        AND ${hasStepOn(Prisma.sql`w."definition"`, brandKitId)}
      RETURNING w."id", w."workspaceId"
    `,
    // Versions are reached through their workflows (`Workflow(workspaceId, status)`, then
    // `WorkflowVersion(workflowId, …)`): no index on versions starts with `workspaceId`.
    tx.$queryRaw<{ id: string; workspaceId: string }[]>`
      UPDATE "WorkflowVersion" v
      SET "definition" = jsonb_set(
            v."definition", '{nodes}', ${rewrittenNodes(Prisma.sql`v."definition"`, brandKitId, toKitId)}
          )
      FROM "Workflow" w
      JOIN "Workspace" ws ON ws."id" = w."workspaceId"
      WHERE v."workflowId" = w."id"
        AND v."workspaceId" = w."workspaceId"
        AND ws."organizationId" = ${organizationId}
        ${inWorkspaces(Prisma.sql`w."workspaceId"`, workspaceIds)}
        AND ${hasStepOn(Prisma.sql`v."definition"`, brandKitId)}
      RETURNING v."workflowId" AS "id", v."workspaceId"
    `,
  ]);
  const rewritten = [...drafts, ...versions];
  return {
    workflowIds: [...new Set(rewritten.map(({ id }) => id))],
    workspaceIds: [...new Set(rewritten.map(({ workspaceId }) => workspaceId))],
  };
};
