import {
  base,
  instance,
  otherDirectoryId,
  record,
  requestId,
  sessionAuth,
  workspaceId,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { retrieveFeedbackRecord, updateFeedbackRecord } from "@/modules/hub/service";
import type { FeedbackRecordData } from "@/modules/hub/types";
import { updateV3FeedbackRecord } from "./operations";

describe("updateV3FeedbackRecord", () => {
  const updateBase = { ...base, authentication: sessionAuth, feedbackRecordId: record.id };
  const updated = { ...record, value_text: "Actually, love it a lot" } as FeedbackRecordData;

  beforeEach(() => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({ data: record, error: null });
    vi.mocked(updateFeedbackRecord).mockResolvedValue({ data: updated, error: null });
  });

  test("requires assignment read access before the organization mutation gate", async () => {
    await updateV3FeedbackRecord({ ...updateBase, body: { value_text: "x" } });

    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      sessionAuth,
      workspaceId,
      "read",
      requestId,
      instance
    );
  });

  test("sends only the fields the caller provided", async () => {
    const response = await updateV3FeedbackRecord({
      ...updateBase,
      body: { value_text: "Actually, love it a lot" },
    });

    expect(response.status).toBe(200);
    expect(updateFeedbackRecord).toHaveBeenCalledWith(record.id, {
      value_text: "Actually, love it a lot",
    });
    expect((await response.json()).data.value_text).toBe("Actually, love it a lot");
  });

  /**
   * The Hub does not check the populated `value_*` against `field_type`, and `field_type` is immutable so it
   * is not in the patch — without reading the record first, a patch could assemble what create rejects. This
   * was reproduced against a live Hub: `{value_number, value_id}` on a `text` record returned 200 with text,
   * number and id all set, leaving no way to tell which value the record means.
   */
  test("rejects a value_* field the stored field_type does not accept", async () => {
    const response = await updateV3FeedbackRecord({
      ...updateBase,
      body: { value_number: 99, value_id: "opt-bogus" },
    });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.invalid_params).toEqual([
      { name: "value_number", reason: 'is not valid for a "text" record (expected one of: value_text)' },
      { name: "value_id", reason: 'is not valid for a "text" record (expected one of: value_text)' },
    ]);
    expect(updateFeedbackRecord).not.toHaveBeenCalled();
  });

  /**
   * `field_type` comes from a remote service and the record DTO treats it as optional, so the cross-check
   * must not turn its absence into a failed update — it used to throw here, which surfaced as a generic 500
   * on an otherwise valid patch.
   */
  test("lets the patch through when the Hub returned no field_type to check against", async () => {
    const { field_type: _dropped, ...typeless } = record;
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: typeless as FeedbackRecordData,
      error: null,
    });

    const response = await updateV3FeedbackRecord({ ...updateBase, body: { value_number: 99 } });

    expect(response.status).toBe(200);
    expect(updateFeedbackRecord).toHaveBeenCalledWith(record.id, { value_number: 99 });
  });

  test("allows the value_* field the stored field_type does accept", async () => {
    const response = await updateV3FeedbackRecord({ ...updateBase, body: { value_text: "corrected" } });

    expect(response.status).toBe(200);
    expect(updateFeedbackRecord).toHaveBeenCalledWith(record.id, { value_text: "corrected" });
  });

  // `value_id` is a legitimate value for a categorical record — the option's stable id — so the check has to
  // be per-type rather than a blanket ban, or correcting a mis-mapped choice id becomes impossible.
  test("allows value_id on a categorical record", async () => {
    const categorical = { ...record, field_type: "categorical", value_id: "opt-1" } as FeedbackRecordData;
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({ data: categorical, error: null });
    vi.mocked(updateFeedbackRecord).mockResolvedValue({ data: categorical, error: null });

    const response = await updateV3FeedbackRecord({ ...updateBase, body: { value_id: "opt-2" } });

    expect(response.status).toBe(200);
    expect(updateFeedbackRecord).toHaveBeenCalledWith(record.id, { value_id: "opt-2" });
  });

  // Non-value fields carry no type contract, so they must not be caught by the cross-check.
  test("allows non-value fields regardless of field_type", async () => {
    const response = await updateV3FeedbackRecord({
      ...updateBase,
      body: { user_id: "u2", language: "de", metadata: { a: 1 } },
    });

    expect(response.status).toBe(200);
  });

  // Provenance is immutable in the Hub, and the allowlist is what enforces it: these have nowhere to go.
  test("drops immutable provenance fields instead of forwarding them", async () => {
    await updateV3FeedbackRecord({
      ...updateBase,
      body: {
        value_text: "x",
        source_type: "hacked",
        source_id: "hacked",
        field_id: "hacked",
        field_type: "nps",
        submission_id: "hacked",
        collected_at: "1999-01-01T00:00:00Z",
        tenant_id: "attacker-tenant",
      },
    });

    expect(updateFeedbackRecord).toHaveBeenCalledWith(record.id, { value_text: "x" });
  });

  // The derived enrichment fields are the Hub's to compute; a caller must not be able to assert them.
  test("drops derived enrichment fields", async () => {
    await updateV3FeedbackRecord({
      ...updateBase,
      body: {
        value_text: "x",
        sentiment: "positive",
        sentiment_score: 1,
        emotions: ["joy"],
        value_text_translated: "fake",
        translation_lang_key: "de-DE",
      },
    });

    expect(updateFeedbackRecord).toHaveBeenCalledWith(record.id, { value_text: "x" });
  });

  test("rejects an empty patch rather than making a pointless round trip", async () => {
    const response = await updateV3FeedbackRecord({ ...updateBase, body: {} });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0].reason).toContain("at least one field");
    expect(updateFeedbackRecord).not.toHaveBeenCalled();
  });

  // The whole reason the update schema is `.pick()`ed from the create fields is that field-level
  // refinements come with it. If that ever stopped holding, update would silently lose create's bounds.
  test.each([
    ["30k text cap", { value_text: "x".repeat(30_001) }],
    ["32KB metadata byte cap", { metadata: { blob: "x".repeat(40_000) } }],
    ["metadata measured in bytes, not code units", { metadata: { blob: "字".repeat(20_000) } }],
  ])("inherits create's %s", async (_name, body) => {
    const response = await updateV3FeedbackRecord({ ...updateBase, body });

    expect(response.status).toBe(422);
    expect(updateFeedbackRecord).not.toHaveBeenCalled();
  });

  // The body is validated before the ownership check, so this confirms that ordering can't be used to
  // distinguish a record you own from one you don't.
  test("gives the same 422 for an invalid body whether or not the record is yours", async () => {
    const own = await updateV3FeedbackRecord({
      ...updateBase,
      body: { value_text: "x".repeat(30_001) },
    }).then((r) => r.json());

    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });
    const foreign = await updateV3FeedbackRecord({
      ...updateBase,
      body: { value_text: "x".repeat(30_001) },
    }).then((r) => r.json());

    expect(foreign).toEqual(own);
  });

  // PATCH is IDOR-shaped upstream exactly like get and delete: the Hub derives the tenant from the record.
  test("refuses a cross-tenant record with 403 and never calls the Hub update", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });

    const response = await updateV3FeedbackRecord({ ...updateBase, body: { value_text: "x" } });

    expect(response.status).toBe(403);
    expect(updateFeedbackRecord).not.toHaveBeenCalled();
  });

  test("refuses an unknown record with the same 403 body as a cross-tenant one", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });
    const crossTenant = await updateV3FeedbackRecord({ ...updateBase, body: { value_text: "x" } }).then((r) =>
      r.json()
    );

    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: null,
      error: { status: 404, message: "not found", detail: "not found" },
    });
    const notFound = await updateV3FeedbackRecord({ ...updateBase, body: { value_text: "x" } });

    expect(notFound.status).toBe(403);
    expect(await notFound.json()).toEqual(crossTenant);
  });

  // An edit is only reviewable if both sides are recorded.
  test("audits both the previous and the new state", async () => {
    const auditLog = { status: "failure" } as unknown as TV3AuditLog;

    await updateV3FeedbackRecord({ ...updateBase, body: { value_text: "new" }, auditLog });

    expect(auditLog.organizationId).toBe("org_1");
    expect(auditLog.targetId).toBe(record.id);
    expect(auditLog.oldObject).toMatchObject({ value_text: "Love it" });
    expect(auditLog.newObject).toMatchObject({ value_text: "Actually, love it a lot" });
  });

  // The guard read the record a moment earlier, so a 404 from the write means it was deleted in between:
  // nothing happened, the service is healthy, and the answer must stay indistinguishable from no-access.
  test("answers a concurrent delete with the guard's 403, not a misleading 502", async () => {
    vi.mocked(updateFeedbackRecord).mockResolvedValue({
      data: null,
      error: { status: 404, message: "not found", detail: "not found" },
    });

    const response = await updateV3FeedbackRecord({ ...updateBase, body: { value_text: "x" } });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this feedback record");
  });

  test("relays the Hub's field-level rejection", async () => {
    vi.mocked(updateFeedbackRecord).mockResolvedValue({
      data: null,
      error: {
        status: 400,
        message: "400",
        detail: "400",
        problemDetail: "One or more request parameters are invalid",
        invalidParams: [{ name: "value_text", reason: "must not contain NULL bytes" }],
      },
    });

    const response = await updateV3FeedbackRecord({ ...updateBase, body: { value_text: "x" } });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.invalid_params).toEqual([{ name: "value_text", reason: "must not contain NULL bytes" }]);
  });
});
