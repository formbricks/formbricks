import "server-only";
import { status } from "@grpc/grpc-js";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import {
  type TBrandKitProjectionRow,
  diffBrandKitRelationships,
  expectedBrandKitRelationships,
  groupBrandKitUpdates,
} from "./brand-kit-relationships";
import { readBrandKitProjectionRows } from "./brand-kit-source";
import type { TAuthzedClient, TAuthzedRelationshipFilter, TAuthzedRelationshipUpdate } from "./client";
import { getAuthzedClient } from "./client";
import { AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES, AUTHZED_MAX_RELATIONSHIP_UPDATES } from "./constants";
import { AuthzedError } from "./errors";
import {
  AUTHZED_MAX_RECONCILIATION_PASSES,
  AuthzedProjectionFencedError,
  AuthzedProjectionUnstableError,
  type TAuthzedProjectionResult,
  runBestEffortProjection,
} from "./projection";
import { deleteRelationshipsInBoundedBatches, packRelationshipUpdateGroups } from "./relationship-batches";
import { readAllRelationships } from "./relationship-reads";

export { expectedBrandKitRelationships, type TBrandKitProjectionRow } from "./brand-kit-relationships";

/**
 * Brand kits, projected from PostgreSQL into SpiceDB (ADR-0066).
 *
 * PostgreSQL is the durable source: `BrandKit.organizationId`, `BrandKit.availability` and the kit's
 * `BrandKitWorkspace` rows (narrowed to workspaces of its organization). The graph never holds a fact on
 * its own, so a rebuild from an empty graph restores everything.
 *
 * Each kit is reconciled to exactly the set its row implies: every missing expected edge is touched and
 * every other edge on the kit deleted, in one write per kit (`diffBrandKitRelationships`), so switching availability never passes through a
 * state with both the all-workspaces marker and workspace edges, or with neither. A pass re-reads the
 * rows after writing and repeats while they moved, and reconciles of one kit never overlap (a per-kit
 * advisory lock held for the whole read-write-re-read), like the dashboard projector (`./dashboard`).
 */

export type TBrandKitProjectionTargets = Readonly<{ brandKitIds?: ReadonlyArray<string> }>;

type TBrandKitSnapshot = ReadonlyArray<TBrandKitProjectionRow>;

const sortedUnique = (ids: ReadonlyArray<string> | undefined): ReadonlyArray<string> =>
  [...new Set(ids ?? [])].sort((left, right) => (left < right ? -1 : Number(left > right)));

const BRAND_KIT_PROJECTION_TRANSACTION_TIMEOUT_MS = 30_000;
const BRAND_KIT_PROJECTION_TRANSACTION_MAX_WAIT_MS = 10_000;
/** See the dashboard projector: a write that misses its deadline keeps the locks through this margin. */
const BRAND_KIT_PROJECTION_WRITE_MARGIN_MS = 5_000;
const LOCK_RELEASE_SLACK_MS = 1_000;
const BRAND_KIT_PROJECTION_LOCK_PREFIX = "authzed-brand-kit:";

const isDeadlineExceeded = (error: unknown): boolean =>
  error instanceof AuthzedError && error.grpcStatus === status.DEADLINE_EXCEEDED;

const assertBeforeDeadline = (deadline: number): void => {
  if (Date.now() >= deadline) throw new AuthzedProjectionFencedError();
};

/**
 * Every SpiceDB write of a pass is fenced by `deadline`, the time by which its advisory locks are still
 * certainly held, so a write sent after a rolled-back pass can't land behind a newer reconcile.
 */
const writeBeforeDeadline = async (
  client: TAuthzedClient,
  batch: ReadonlyArray<TAuthzedRelationshipUpdate>,
  deadline: number
): Promise<void> => {
  assertBeforeDeadline(deadline);
  try {
    await client.writeRelationships(batch, { deadline });
  } catch (error) {
    if (isDeadlineExceeded(error)) {
      const wait = deadline + BRAND_KIT_PROJECTION_WRITE_MARGIN_MS - LOCK_RELEASE_SLACK_MS - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    throw error;
  }
};

const readSnapshot = async (
  tx: Prisma.TransactionClient,
  brandKitIds: ReadonlyArray<string>
): Promise<TBrandKitSnapshot> => readBrandKitProjectionRows({ id: { in: [...brandKitIds] } }, tx);

const writeSnapshot = async (
  client: TAuthzedClient,
  brandKitIds: ReadonlyArray<string>,
  snapshot: TBrandKitSnapshot,
  deadline: number
): Promise<void> => {
  const kitsById = new Map(snapshot.map((row) => [row.id, row]));
  // A deleted kit is not a revocation (see the trigger migration): every kit decision resolves the row in
  // PostgreSQL first, so its leftover edges grant nothing.
  const deletionFilters: TAuthzedRelationshipFilter[] = brandKitIds
    .filter((brandKitId) => !kitsById.has(brandKitId))
    .map((brandKitId) => ({ resourceId: brandKitId, resourceType: "brand_kit" }));

  // The kits' reads are independent: a bounded number in flight, so a reconcile of many kits doesn't
  // spend its write window on sequential reads. Each kit's updates stay one group (`groupBrandKitUpdates`).
  const updateGroups = (
    await mapWithConcurrency(snapshot, AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES, async (row) => {
      const { relationships: current } = await readAllRelationships(client, {
        resourceId: row.id,
        resourceType: "brand_kit",
      });
      return groupBrandKitUpdates(
        diffBrandKitRelationships(current, expectedBrandKitRelationships(row)),
        AUTHZED_MAX_RELATIONSHIP_UPDATES
      );
    })
  ).flat();

  for (const batch of packRelationshipUpdateGroups(updateGroups)) {
    await writeBeforeDeadline(client, batch, deadline); // NOSONAR
  }
  await deleteRelationshipsInBoundedBatches(client, deletionFilters, () => assertBeforeDeadline(deadline));
};

/**
 * Converge each named kit's relationships to what PostgreSQL implies. Never throws: failures come back
 * as `{ status: "failed" }`, so callers must inspect the result.
 */
export const reconcileBrandKitRelationships = (
  targets: TBrandKitProjectionTargets
): Promise<TAuthzedProjectionResult> =>
  runBestEffortProjection("reconcile_brand_kit_relationships", "brand_kit", async () => {
    const brandKitIds = sortedUnique(targets.brandKitIds);
    if (brandKitIds.length === 0) return 0;

    const client = getAuthzedClient();
    const lockKeys = brandKitIds.map((id) => BRAND_KIT_PROJECTION_LOCK_PREFIX + id);
    return prisma.$transaction(
      async (tx) => {
        const writeDeadline =
          Date.now() + BRAND_KIT_PROJECTION_TRANSACTION_TIMEOUT_MS - BRAND_KIT_PROJECTION_WRITE_MARGIN_MS;
        // Held until the transaction ends, taken in the (sorted) array's order.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(key)) FROM unnest(${lockKeys}::text[]) AS key`;

        for (let pass = 1; pass <= AUTHZED_MAX_RECONCILIATION_PASSES; pass++) {
          const sourceSnapshot = await readSnapshot(tx, brandKitIds);
          await writeSnapshot(client, brandKitIds, sourceSnapshot, writeDeadline);

          if (JSON.stringify(sourceSnapshot) === JSON.stringify(await readSnapshot(tx, brandKitIds))) {
            return pass;
          }
        }

        throw new AuthzedProjectionUnstableError();
      },
      {
        maxWait: BRAND_KIT_PROJECTION_TRANSACTION_MAX_WAIT_MS,
        timeout: BRAND_KIT_PROJECTION_TRANSACTION_TIMEOUT_MS,
      }
    );
  });

/**
 * Every kit's workspace edge onto one workspace, by subject — for a deleted workspace. Its
 * `BrandKitWorkspace` rows cascade and queue their own events; this clears the edges in one delete.
 */
export const brandKitRelationshipsOnWorkspaceFilter = (workspaceId: string): TAuthzedRelationshipFilter => ({
  resourceType: "brand_kit",
  subject: { objectId: workspaceId, objectType: "workspace" },
});
