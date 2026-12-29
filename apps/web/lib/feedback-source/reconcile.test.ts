import {
  TENANT_ID,
  UPDATE_FIELD_KEYS,
  arrangeConflict,
  conflict,
  logger,
  mockCreateFeedbackRecordsBatch,
  mockListFeedbackRecords,
  mockUpdateFeedbackRecord,
  reconcileFeedbackRecords,
  record,
} from "./__mocks__/reconcile-setup";
import { describe, expect, test } from "vitest";

const created = () => ({ data: { id: "new-record" }, error: null });
const hubDown = () => ({ data: null, error: { status: 500, message: "boom", detail: "" } });

describe("reconcileFeedbackRecords", () => {
  test("creates records that do not exist yet and touches nothing else", async () => {
    mockCreateFeedbackRecordsBatch.mockResolvedValue({ results: [created(), created()] });

    const result = await reconcileFeedbackRecords([record(), record({ field_id: "q2" })], TENANT_ID);

    expect(result).toEqual({ created: 2, reconciled: 0, superseded: 0, failures: [] });
    expect(mockListFeedbackRecords).not.toHaveBeenCalled();
    expect(mockUpdateFeedbackRecord).not.toHaveBeenCalled();
  });

  test("does nothing at all for an empty record set", async () => {
    const result = await reconcileFeedbackRecords([], TENANT_ID);

    expect(result).toEqual({ created: 0, reconciled: 0, superseded: 0, failures: [] });
    expect(mockCreateFeedbackRecordsBatch).not.toHaveBeenCalled();
  });

  // The defect this module exists to fix: a response ingested as a partial, then finished with a
  // changed answer, used to 409 and leave Hub holding the old value forever.
  test("updates an existing record instead of dropping the conflict", async () => {
    arrangeConflict();

    const result = await reconcileFeedbackRecords([record({ value_text: "red" })], TENANT_ID);

    expect(result).toEqual({ created: 0, reconciled: 1, superseded: 0, failures: [] });
    expect(mockUpdateFeedbackRecord).toHaveBeenCalledWith(
      "existing",
      expect.objectContaining({ value_text: "red" })
    );
  });

  /**
   * Pins toUpdateParams against UPDATE_FIELD_KEYS, which is itself checked against the SDK's
   * FeedbackRecordUpdateParams at compile time. Together: an SDK bump that adds an update-eligible
   * field breaks the build, and forgetting to actually send one breaks this test.
   */
  test("sends exactly the fields Hub's update request accepts", async () => {
    arrangeConflict();

    await reconcileFeedbackRecords([record()], TENANT_ID);

    // The identifying fields (source_*, field_*, submission_id, collected_at) are not part of that
    // request and must not be sent.
    const [, payload] = mockUpdateFeedbackRecord.mock.calls[0];
    expect(Object.keys(payload).sort()).toEqual(Object.keys(UPDATE_FIELD_KEYS).sort());
  });

  /**
   * value_text is nullable on create but typed `string` on update, and transform.ts never emits a record
   * without a value, so a null here means "no answer to send" and must not reach Hub. The coercion is a
   * one-liner, so nothing else would go red if it were dropped.
   */
  test("never sends a null value_text — null means leave unchanged, not erase", async () => {
    arrangeConflict();

    await reconcileFeedbackRecords([record({ value_text: null })], TENANT_ID);

    const [, payload] = mockUpdateFeedbackRecord.mock.calls[0];
    expect(payload.value_text).toBeUndefined();
    expect(payload).not.toHaveProperty("value_text", null);
  });

  /**
   * value_id is the charts' grouping key (ENG-1673). Omitting it from the PATCH left a corrected
   * single-select pointing at the old choice id while its text showed the new answer — the
   * correction landed everywhere except the place that reads it.
   */
  test("carries the changed choice id, not just its label", async () => {
    arrangeConflict();

    await reconcileFeedbackRecords(
      [record({ field_type: "categorical", value_text: "Red", value_id: "choice-red" })],
      TENANT_ID
    );

    expect(mockUpdateFeedbackRecord).toHaveBeenCalledWith(
      "existing",
      expect.objectContaining({ value_id: "choice-red", value_text: "Red" })
    );
  });

  test("a non-409 error is reported as a failure against its own record", async () => {
    mockCreateFeedbackRecordsBatch.mockResolvedValue({ results: [created(), hubDown()] });

    const result = await reconcileFeedbackRecords([record(), record({ field_id: "q2" })], TENANT_ID);

    expect(result.created).toBe(1);
    expect(result.failures).toEqual([{ index: 1, error: { status: 500, message: "boom", detail: "" } }]);
    expect(mockListFeedbackRecords).not.toHaveBeenCalled();
  });

  // Seen against the real Hub: while a tenant purge runs, a create answers 409 with code
  // `tenant_write_conflict` (the SDK has already retried it). That is not "already exists": there is
  // nothing to look up, and reading it as a conflict logged an invariant breach for a plain retryable wait.
  test("a 409 from a tenant purge is a retryable failure, not a conflict to reconcile", async () => {
    mockCreateFeedbackRecordsBatch.mockResolvedValue({
      results: [
        {
          data: null,
          error: { status: 409, message: "Conflict", detail: "", code: "tenant_write_conflict" },
        },
      ],
    });

    const result = await reconcileFeedbackRecords([record()], TENANT_ID);

    // The code is kept, so the import job can tell this 409 apart and retry it on a later run.
    expect(result.failures).toEqual([
      expect.objectContaining({
        index: 0,
        error: expect.objectContaining({ status: 409, code: "tenant_write_conflict" }),
      }),
    ]);
    expect(mockListFeedbackRecords).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("a failed lookup does not lead to an update", async () => {
    mockCreateFeedbackRecordsBatch.mockResolvedValue({ results: [conflict()] });
    mockListFeedbackRecords.mockResolvedValue({ data: null, error: { status: 500 } });

    const result = await reconcileFeedbackRecords([record()], TENANT_ID);

    expect(result.reconciled).toBe(0);
    expect(result.failures).toHaveLength(1);
    expect(mockUpdateFeedbackRecord).not.toHaveBeenCalled();
    // Same ENG-1916 contract as the batch-create failure path below: handled, so not an error log.
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("a failed update is a failure, not a silent success", async () => {
    mockCreateFeedbackRecordsBatch.mockResolvedValue({ results: [conflict()] });
    mockListFeedbackRecords.mockResolvedValue({ data: { data: [{ id: "existing" }] }, error: null });
    mockUpdateFeedbackRecord.mockResolvedValue({ data: null, error: { status: 500 } });

    const result = await reconcileFeedbackRecords([record()], TENANT_ID);

    expect(result.reconciled).toBe(0);
    expect(result.failures).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  /**
   * The log levels on this path are an operator-visible contract (ENG-1916): one warn per run from
   * the caller, per-record detail at debug, and never error for a handled Hub failure. Reconcile
   * therefore reports failures by returning them. Pinned because reinstating a logger.error here
   * would silently reintroduce the 2N+1 outage spam that change removed.
   */
  test("does not log a handled Hub failure — it returns it for the caller to report", async () => {
    mockCreateFeedbackRecordsBatch.mockResolvedValue({ results: [hubDown()] });

    const result = await reconcileFeedbackRecords([record()], TENANT_ID);

    expect(result.failures).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
