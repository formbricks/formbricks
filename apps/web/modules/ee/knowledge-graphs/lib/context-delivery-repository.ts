import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@formbricks/database";
import { TAXONOMY_CONTEXT_RESPONSE_BYTES } from "@/modules/hub/context-response-limit";

export const CONTEXT_DELIVERY_LIMITS = {
  batch: 20,
  concurrency: 4,
  leaseSeconds: 60,
  httpTimeoutMs: 15_000,
  workBudgetMs: 45_000,
  responseBytes: TAXONOMY_CONTEXT_RESPONSE_BYTES,
  repairScan: 100,
  repairSlots: 4,
} as const;

export type TContextDeliveryCandidate = Readonly<{ datasetId: string; organizationId: string }>;
export type TContextDeliveryClaim = TContextDeliveryCandidate &
  Readonly<{
    version: number;
    graphId: string;
    graphRevision: number;
    document: unknown;
    token: string;
    correlationId: string;
  }>;

/** Walk at most 100 metadata rows, reserving capacity for a missed source-trigger snapshot. */
const takeRepairCandidates = () =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO "TaxonomyContextDeliveryCursor" ("id") VALUES (1) ON CONFLICT DO NOTHING`;
    const [cursor] = await tx.$queryRaw<{ lastDatasetId: string | null }[]>`
    SELECT "lastDatasetId" FROM "TaxonomyContextDeliveryCursor" WHERE "id"=1 FOR UPDATE SKIP LOCKED`;
    if (!cursor) return [];
    const rows = await tx.$queryRaw<(TContextDeliveryCandidate & { stale: boolean })[]>`
    WITH page AS MATERIALIZED (
      SELECT "id", "organizationId", "knowledgeGraphId" FROM "FeedbackDirectory"
      WHERE "id" > ${cursor.lastDatasetId ?? ""} ORDER BY "id" LIMIT ${CONTEXT_DELIVERY_LIMITS.repairScan}
    ) SELECT d."id" AS "datasetId", d."organizationId",
      (s."feedbackDirectoryId" IS NULL OR
        (s."desiredGraphId",s."desiredGraphRevision") IS DISTINCT FROM (g."id",g."revision")) AS stale
    FROM page d JOIN "KnowledgeGraph" g ON g."id"=d."knowledgeGraphId" AND g."organizationId"=d."organizationId"
    LEFT JOIN "TaxonomyContextDelivery" s ON s."feedbackDirectoryId"=d."id" ORDER BY d."id"`;
    const candidates: TContextDeliveryCandidate[] = [];
    let lastDatasetId: string | null = null;
    for (const row of rows) {
      lastDatasetId = row.datasetId;
      if (row.stale) candidates.push({ datasetId: row.datasetId, organizationId: row.organizationId });
      // Do not advance past work that did not fit: it remains first on the next repair tick.
      if (candidates.length === CONTEXT_DELIVERY_LIMITS.repairSlots) break;
    }
    await tx.taxonomyContextDeliveryCursor.update({ where: { id: 1 }, data: { lastDatasetId } });
    return candidates;
  });

export const takeTaxonomyContextDeliveryCandidates = async () => {
  const repair = await takeRepairCandidates();
  const due = await prisma.$queryRaw<TContextDeliveryCandidate[]>`
    SELECT s."feedbackDirectoryId" AS "datasetId", d."organizationId" FROM "TaxonomyContextDelivery" s
    JOIN "FeedbackDirectory" d ON d."id"=s."feedbackDirectoryId"
    WHERE s."appliedVersion" < s."desiredVersion" AND s."nextAttemptAt" <= clock_timestamp()
      AND (s."leaseExpiresAt" IS NULL OR s."leaseExpiresAt" <= clock_timestamp())
    ORDER BY s."nextAttemptAt", s."feedbackDirectoryId" LIMIT ${CONTEXT_DELIVERY_LIMITS.batch}`;
  return [
    ...new Map([...repair, ...due].map((candidate) => [candidate.datasetId, candidate])).values(),
  ].slice(0, CONTEXT_DELIVERY_LIMITS.batch);
};

/** Locks follow source writers: org, dataset, then state. No transaction spans a network request. */
export const claimTaxonomyContextDelivery = (candidate: TContextDeliveryCandidate) =>
  prisma.$transaction(async (tx) => {
    const orgs = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Organization" WHERE "id"=${candidate.organizationId} FOR KEY SHARE`;
    if (!orgs.length) return null;
    const [dataset] = await tx.$queryRaw<{ knowledgeGraphId: string }[]>`
    SELECT "knowledgeGraphId" FROM "FeedbackDirectory"
    WHERE "id"=${candidate.datasetId} AND "organizationId"=${candidate.organizationId} FOR SHARE`;
    if (!dataset) return null;
    const graph = await tx.knowledgeGraph.findFirst({
      where: {
        id: dataset.knowledgeGraphId,
        organizationId: candidate.organizationId,
      },
      select: { id: true, revision: true },
    });
    if (!graph) return null;
    // An existing locked row is skipped, never waited on through a no-op UPSERT.
    await tx.$executeRaw`INSERT INTO "TaxonomyContextDelivery" ("feedbackDirectoryId","desiredGraphId","desiredGraphRevision")
    SELECT ${candidate.datasetId}, ${graph.id}, ${graph.revision}
    WHERE NOT EXISTS (SELECT 1 FROM "TaxonomyContextDelivery" WHERE "feedbackDirectoryId"=${candidate.datasetId})
    ON CONFLICT ("feedbackDirectoryId") DO NOTHING`;
    const locked = await tx.$queryRaw<{ feedbackDirectoryId: string }[]>`
    SELECT "feedbackDirectoryId" FROM "TaxonomyContextDelivery"
    WHERE "feedbackDirectoryId"=${candidate.datasetId} FOR UPDATE SKIP LOCKED`;
    if (!locked.length) return null;
    // Re-read source under the parent locks, rather than repairing from the inventory's old snapshot.
    await tx.$executeRaw`SELECT taxonomy_context_request(${candidate.datasetId}, ${graph.id}, ${graph.revision})`;
    const [state] = await tx.$queryRaw<
      {
        desiredVersion: number;
        correlationId: string;
      }[]
    >`UPDATE "TaxonomyContextDelivery" SET "leaseToken"=${randomUUID()},
    "leaseExpiresAt"=clock_timestamp()+${CONTEXT_DELIVERY_LIMITS.leaseSeconds} * interval '1 second',
    "updatedAt"=clock_timestamp()
    WHERE "feedbackDirectoryId"=${candidate.datasetId} AND "appliedVersion" < "desiredVersion"
    AND "nextAttemptAt" <= clock_timestamp()
    AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= clock_timestamp())
    RETURNING "desiredVersion", "correlationId"`;
    if (!state) return null;
    const receipt = await tx.taxonomyContextDelivery.findUniqueOrThrow({
      where: { feedbackDirectoryId: candidate.datasetId },
      select: { leaseToken: true },
    });
    const revision = await tx.knowledgeGraphRevision.findFirst({
      where: {
        graphId: graph.id,
        revision: graph.revision,
        graph: { organizationId: candidate.organizationId },
      },
      select: { document: true },
    });
    if (!receipt.leaseToken) throw new Error("Missing taxonomy context delivery lease");
    return {
      ...candidate,
      version: state.desiredVersion,
      graphId: graph.id,
      graphRevision: graph.revision,
      document: revision?.document,
      token: receipt.leaseToken,
      correlationId: state.correlationId,
    } satisfies TContextDeliveryClaim;
  });

/** An old worker can acknowledge only its exact snapshot while its own lease is still live. */
export const acknowledgeTaxonomyContextDelivery = async (claim: TContextDeliveryClaim, hash: string) =>
  (await prisma.$executeRaw`UPDATE "TaxonomyContextDelivery" s SET
    "appliedVersion"=${claim.version}, "appliedGraphId"=${claim.graphId}, "appliedGraphRevision"=${claim.graphRevision},
    "appliedContentHash"=${hash}, "leaseToken"=NULL, "leaseExpiresAt"=NULL, "attempts"=0,
    "lastFailureCategory"=NULL, "nextAttemptAt"=clock_timestamp(), "updatedAt"=clock_timestamp()
    FROM "FeedbackDirectory" d WHERE d."id"=s."feedbackDirectoryId" AND d."organizationId"=${claim.organizationId}
    AND s."feedbackDirectoryId"=${claim.datasetId} AND s."leaseToken"=${claim.token}
    AND s."leaseExpiresAt" > clock_timestamp()`) === 1;

/** A failure of an old snapshot must not impose its cooldown on a newer desired configuration. */
export const failTaxonomyContextDelivery = (
  claim: TContextDeliveryClaim,
  category: string,
  retryAfter: Date | null = null
) => prisma.$queryRaw<
  {
    desiredVersion: number;
    desiredGraphId: string;
    desiredGraphRevision: number;
    appliedVersion: number;
    appliedGraphId: string | null;
    appliedGraphRevision: number | null;
    attempts: number;
    nextAttemptAt: Date;
  }[]
>`UPDATE "TaxonomyContextDelivery" s SET
  "attempts"=CASE WHEN s."desiredVersion"=${claim.version} THEN LEAST(s."attempts"+1,30) ELSE s."attempts" END,
  "nextAttemptAt"=CASE WHEN s."desiredVersion"=${claim.version} THEN GREATEST(clock_timestamp()+
    (CASE s."attempts" WHEN 0 THEN 60 WHEN 1 THEN 120 WHEN 2 THEN 240 ELSE 300 END) * interval '1 second',
    ${retryAfter}::timestamptz)
    ELSE clock_timestamp() END,
  "lastFailureCategory"=CASE WHEN s."desiredVersion"=${claim.version} THEN ${category} ELSE NULL END,
  "leaseToken"=NULL, "leaseExpiresAt"=NULL, "updatedAt"=clock_timestamp()
  FROM "FeedbackDirectory" d WHERE d."id"=s."feedbackDirectoryId" AND d."organizationId"=${claim.organizationId}
  AND s."feedbackDirectoryId"=${claim.datasetId} AND s."leaseToken"=${claim.token}
  AND s."leaseExpiresAt" > clock_timestamp()
  RETURNING s."desiredVersion",s."desiredGraphId",s."desiredGraphRevision",s."appliedVersion",s."appliedGraphId",
    s."appliedGraphRevision",s."attempts",s."nextAttemptAt"`;
