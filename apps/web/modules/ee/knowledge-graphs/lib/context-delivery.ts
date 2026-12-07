import "server-only";
import type { Client } from "@formbricks/hub";
import { logger } from "@formbricks/logger";
import { getHubClient } from "@/modules/hub/hub-client";
import { ContextDeliveryFailure, deliverTaxonomyContext } from "./context-delivery-contract";
import {
  CONTEXT_DELIVERY_LIMITS,
  acknowledgeTaxonomyContextDelivery,
  claimTaxonomyContextDelivery,
  failTaxonomyContextDelivery,
  takeTaxonomyContextDeliveryCandidates,
} from "./context-delivery-repository";

export const drainTaxonomyContextDeliveries = async ({
  client = getHubClient(),
  clock = Date.now,
}: { client?: Client | null; clock?: () => number } = {}) => {
  const candidates = await takeTaxonomyContextDeliveryCandidates();
  const deadline = clock() + CONTEXT_DELIVERY_LIMITS.workBudgetMs;
  let cursor = 0;
  let delivered = 0;
  let failed = 0;
  await Promise.all(
    Array.from({ length: CONTEXT_DELIVERY_LIMITS.concurrency }, async () => {
      while (cursor < candidates.length && clock() < deadline) {
        const candidate = candidates[cursor++];
        const claim = await claimTaxonomyContextDelivery(candidate);
        if (!claim) continue;
        try {
          const hash = await deliverTaxonomyContext(client, claim);
          if (await acknowledgeTaxonomyContextDelivery(claim, hash)) delivered++;
        } catch (error) {
          const category = error instanceof ContextDeliveryFailure ? error.category : "delivery_failure";
          const retryAfter = error instanceof ContextDeliveryFailure ? error.retryAfter : null;
          const [state] = await failTaxonomyContextDelivery(claim, category, retryAfter);
          failed++;
          logger.warn(
            {
              datasetId: claim.datasetId,
              organizationId: claim.organizationId,
              correlationId: claim.correlationId,
              dispatchedVersion: claim.version,
              dispatchedGraphId: claim.graphId,
              dispatchedGraphRevision: claim.graphRevision,
              category,
              ...state,
            },
            "Taxonomy context delivery will retry"
          );
        }
      }
    })
  );
  return { delivered, failed };
};
