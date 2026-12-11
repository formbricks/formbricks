import "server-only";
import { status } from "@grpc/grpc-js";
import type { TAuthzedClient, TAuthzedRelationshipUpdate } from "./client";
import { AuthzedError } from "./errors";
import { AuthzedProjectionFencedError } from "./projection";
import { packRelationshipUpdateGroups } from "./relationship-batches";

/**
 * A projector holds PostgreSQL row locks across these writes. Its gRPC deadline ends before the
 * transaction timeout. If a timed-out write may still commit, retain the locks through the margin,
 * ending a second early so the original error can leave the transaction before Prisma expires it.
 * The saving path also reconciles after commit to repair commits beyond that heuristic margin.
 */
export const writeProjectionWithinLock = async (
  client: Pick<TAuthzedClient, "writeRelationships">,
  groups: ReadonlyArray<ReadonlyArray<TAuthzedRelationshipUpdate>>,
  deadline: number,
  marginMs: number
): Promise<void> => {
  for (const batch of packRelationshipUpdateGroups(groups)) {
    if (Date.now() >= deadline) throw new AuthzedProjectionFencedError();
    try {
      await client.writeRelationships(batch, { deadline });
    } catch (error) {
      if (error instanceof AuthzedError && error.grpcStatus === status.DEADLINE_EXCEEDED) {
        const wait = deadline + marginMs - 1_000 - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      }
      throw error;
    }
  }
};
