import { beforeEach, vi } from "vitest";
import * as hub from "@formbricks/hub";
import type { FeedbackRecordCreateParams } from "../types";
import { HubApiError } from "../utils";

vi.mock("@formbricks/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// Stands in for the fail-fast fetch the service builds once at import, so a test can tell it apart.
const { mockFailFastFetch } = vi.hoisted(() => ({ mockFailFastFetch: vi.fn() }));

vi.mock("@formbricks/hub", () => ({
  createHubFetch: vi.fn(() => mockFailFastFetch),
  batchDeleteFeedbackRecords: vi.fn(),
  countFeedbackRecords: vi.fn(),
  countTaxonomyNodeRecords: vi.fn(),
  createFeedbackRecord: vi.fn(),
  createTaxonomyRun: vi.fn(),
  deleteFeedbackRecord: vi.fn(),
  deleteTenantData: vi.fn(),
  getActiveTaxonomyTree: vi.fn(),
  getEnrichmentStatus: vi.fn(),
  getFeedbackRecord: vi.fn(),
  getTaxonomyRun: vi.fn(),
  getTaxonomyRunTree: vi.fn(),
  listFeedbackRecords: vi.fn(),
  listTaxonomyFields: vi.fn(),
  listTaxonomyNodeRecords: vi.fn(),
  listTaxonomyRuns: vi.fn(),
  purgeTenantFeedbackRecords: vi.fn(),
  removeTaxonomyNode: vi.fn(),
  renameTaxonomyNode: vi.fn(),
  semanticSearchFeedbackRecords: vi.fn(),
  similarFeedbackRecords: vi.fn(),
  updateFeedbackRecord: vi.fn(),
}));

vi.mock("../hub-client", () => ({
  getHubClient: vi.fn(),
}));

vi.mock("@/lib/cache", () => ({
  cache: {
    withCache: vi.fn(async (fn: () => Promise<unknown>) => await fn()),
  },
}));

export const { getHubClient } = await import("../hub-client");

/** Opaque to the service: it only ever hands the client to the SDK functions. */
export const client = { id: "hub-client" } as unknown as hub.Client;

export const useClient = () => vi.mocked(getHubClient).mockReturnValue(client);

/** The `{ data, request, response }` a `throwOnError` call resolves with. */
export const resolved = (data: unknown) =>
  ({ data, request: new Request("https://hub.test"), response: new Response() }) as never;

/** What `hub-client.ts`'s error interceptor produces for a non-2xx response. */
export const apiError = (status: number, body?: unknown) => new HubApiError(status, body, new Headers());

export const NO_CONFIG_MESSAGE = "HUB_API_KEY is not set; Hub integration is disabled.";

export const sampleInput: FeedbackRecordCreateParams = {
  field_id: "el-1",
  field_type: "rating",
  source_type: "formbricks_survey",
  source_id: "survey-1",
  source_name: "Test Survey",
  field_label: "Question?",
  value_number: 5,
  collected_at: "2026-02-24T10:00:00.000Z",
  submission_id: "sub-1",
  tenant_id: "tenant-1",
};

beforeEach(() => {
  vi.clearAllMocks();
});

export { mockFailFastFetch };
