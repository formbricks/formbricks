import "server-only";
import type { JobHandler, TGlobalScopeJobData } from "@formbricks/jobs";
import { drainTaxonomyContextDeliveries } from "./context-delivery";

/** PostgreSQL owns retries and leases. A queue tick only wakes bounded, overlap-safe delivery. */
export const processTaxonomyContextDeliveryJob: JobHandler<TGlobalScopeJobData> = async () => {
  await drainTaxonomyContextDeliveries();
};
