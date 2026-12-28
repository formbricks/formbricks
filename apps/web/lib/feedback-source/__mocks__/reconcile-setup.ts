import { beforeEach, vi } from "vitest";
import type { FeedbackRecordCreateParams } from "@/modules/hub/types";

vi.mock("server-only", () => ({}));

export const mockCreateFeedbackRecordsBatch =
  vi.fn<
    (...args: Parameters<typeof import("@/modules/hub").createFeedbackRecordsBatch>) => Promise<unknown>
  >();
export const mockListFeedbackRecords =
  vi.fn<(...args: Parameters<typeof import("@/modules/hub").listFeedbackRecords>) => Promise<unknown>>();
export const mockUpdateFeedbackRecord =
  vi.fn<(...args: Parameters<typeof import("@/modules/hub").updateFeedbackRecord>) => Promise<unknown>>();

vi.mock("@/modules/hub", () => ({
  createFeedbackRecordsBatch: (...args: Parameters<typeof mockCreateFeedbackRecordsBatch>) =>
    mockCreateFeedbackRecordsBatch(...args),
  listFeedbackRecords: (...args: Parameters<typeof mockListFeedbackRecords>) =>
    mockListFeedbackRecords(...args),
  updateFeedbackRecord: (...args: Parameters<typeof mockUpdateFeedbackRecord>) =>
    mockUpdateFeedbackRecord(...args),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

export const {
  isRetryableOnLaterImportRun,
  isTransientReconcileFailure,
  reconcileFeedbackRecords,
  UPDATE_FIELD_KEYS,
} = await import("../reconcile");
export const { logger } = await import("@formbricks/logger");

export const TENANT_ID = "clxxxxxxxxxxxxxxxx004";

export const record = (overrides: Partial<FeedbackRecordCreateParams> = {}): FeedbackRecordCreateParams => ({
  tenant_id: TENANT_ID,
  submission_id: "response-1",
  source_type: "formbricks",
  field_id: "q1",
  field_type: "text",
  value_text: "red",
  ...overrides,
});

export const conflict = () => ({ data: null, error: { status: 409, message: "conflict", detail: "" } });

/** Wire up a conflict that resolves to `existing-record` so a test can focus on the PATCH itself. */
export const arrangeConflict = () => {
  mockCreateFeedbackRecordsBatch.mockResolvedValue({ results: [conflict()] });
  mockListFeedbackRecords.mockResolvedValue({ data: { data: [{ id: "existing" }] }, error: null });
  mockUpdateFeedbackRecord.mockResolvedValue({ data: { id: "existing" }, error: null });
};

beforeEach(() => {
  vi.clearAllMocks();
});
