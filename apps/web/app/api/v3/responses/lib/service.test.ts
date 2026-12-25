import {
  RESPONSE_ID,
  SCOPE,
  mockDeleteDisplay,
  mockDrain,
  mockEnqueue,
  mockReduceQuotas,
  mockTransaction,
  mockTxDelete,
  mockTxSurvey,
} from "./__mocks__/service-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { POST_COMMIT_DRAIN_WAIT_MS } from "@/modules/deletion-cleanup/lib/drain-after-commit";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { deleteScopedResponse } from "./service";

/**
 * Runs the callback with a tx whose `response.delete` and `survey.findUnique` are our spies, like a
 * real interactive transaction. The survey is a separate query rather than a join precisely so the
 * delete keeps raising P2025 — see the service's own note.
 */
const runTransaction = (
  result: unknown,
  survey: unknown = {
    blocks: [],
    questions: [],
    workspaceId: "ws_1",
    workspace: { organizationId: "org_1" },
  }
) => {
  mockTxDelete.mockResolvedValue(result);
  mockTxSurvey.mockResolvedValue(survey);
  mockTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({ response: { delete: mockTxDelete }, survey: { findUnique: mockTxSurvey } })
  );
};

const deletedRow = (over: Record<string, unknown> = {}) => ({
  id: RESPONSE_ID,
  finished: true,
  surveyId: "svy_1",
  data: {},
  meta: {},
  displayId: null,
  ...over,
});

describe("deleteScopedResponse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnqueue.mockResolvedValue({ drainNowIds: [] });
    mockDrain.mockResolvedValue({ done: 0, again: 0, failed: 0 });
  });

  /**
   * The security core of the service. `Response` has no `workspaceId` column, so tenancy is only
   * expressible as `survey: { workspaceId }` — and it has to be in the `where` of the delete itself, not
   * a check before it. A bare-id delete with a prior ownership read has a window between the two and
   * relies on nobody ever calling the accessor directly.
   */
  test("scopes the delete by workspace, never by bare id", async () => {
    runTransaction(deletedRow());

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(mockTxDelete).toHaveBeenCalledTimes(1);
    const { where } = mockTxDelete.mock.calls[0][0];
    expect(where).toStrictEqual({ id: RESPONSE_ID, survey: { workspaceId: "ws_1" } });
  });

  test("marks the deleted response for email copy erasure in the transaction", async () => {
    runTransaction(deletedRow());

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith(
      { responseId: RESPONSE_ID },
      expect.any(Object)
    );
  });

  test("rolls back when the email erasure request fails", async () => {
    runTransaction(deletedRow());
    vi.mocked(requestEmailAuditErasureRequired).mockRejectedValueOnce(new Error("audit unavailable"));

    await expect(deleteScopedResponse(RESPONSE_ID, SCOPE)).rejects.toThrow("audit unavailable");
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(mockDrain).not.toHaveBeenCalled();
  });

  /**
   * The file URLs live only inside `response.data`, so reading them after the delete returns nothing —
   * the delete's own select is the only place they can come from. The same select carries the scalars
   * the audit trail records, for the same reason: the row is gone afterwards.
   */
  test("captures the file data and the audit scalars in the delete's own select", async () => {
    runTransaction(deletedRow());

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    const { select } = mockTxDelete.mock.calls[0][0];
    expect(select.data).toBe(true);
    // What the audit event records. Losing any of these silently thins the trail.
    for (const field of ["id", "createdAt", "finished", "surveyId", "ttc", "variables", "language"]) {
      expect(select[field]).toBe(true);
    }
  });

  /**
   * The audit event records this row, and `redactPII` matches exact key names — so `meta.ipAddress`
   * would reach the audit store in plaintext, and a workspace's own contact attributes would survive
   * wherever their key is not one of the standard ones. Both are named by this resource's contract as
   * never exposed in any view, and neither is read by anything here, so the select is the right place
   * to stop them. `contactId` and `surveyId` keep the record reviewable.
   */
  test("does not select the two fields the contract never exposes", async () => {
    runTransaction(deletedRow());

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    const { select } = mockTxDelete.mock.calls[0][0];
    expect(select.meta).toBeUndefined();
    expect(select.contactAttributes).toBeUndefined();
    // Still identifiable for review, without carrying the respondent's identity.
    expect(select.contactId).toBe(true);
  });

  /**
   * Load-bearing, not stylistic. A `delete` whose select pulls a relation is compiled read-then-delete
   * on Prisma 7 and stops raising P2025 when the row is already gone, so a concurrent loser is told it
   * succeeded. The real-Postgres race in `service.integration.test.ts` measures that; this pins the
   * shape cheaply so the join cannot creep back in.
   */
  test("keeps the delete's select free of relations, and reads the survey separately", async () => {
    runTransaction(deletedRow());

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    const { select } = mockTxDelete.mock.calls[0][0];
    const relations = Object.entries(select).filter(([, v]) => typeof v === "object" && v !== null);
    expect(relations).toStrictEqual([]);

    // Both shapes, matching v1/v2 and the helper's documented union — not just `blocks`.
    expect(mockTxSurvey).toHaveBeenCalledWith({
      where: { id: "svy_1" },
      select: {
        blocks: true,
        questions: true,
        workspaceId: true,
        workspace: { select: { organizationId: true } },
      },
    });
  });

  /**
   * Regression guard, and the reason it is phrased as a never-call.
   *
   * `ResponseQuotaLink` is `onDelete: Cascade` and the repo's only fullness predicate is
   * `screenedInCount >= quota.limit` over those live rows, so the cascade already returns the capacity.
   * `reduceQuotaLimits` decrements `SurveyQuota.limit` — the customer's configured target — which
   * cancels the freed slot and ratchets the limit down irreversibly. The dashboard exposes that as an
   * explicit opt-in checkbox; an API delete must not do it silently.
   *
   * Asserted against the mock rather than the DB because the earlier version of this test asserted only
   * that the mock *was* called, which cannot observe the direction of the effect. The real-Postgres
   * counterpart in `service.integration.test.ts` measures the quota state itself.
   */
  test("never shrinks the configured quota limit", async () => {
    runTransaction(deletedRow());

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(mockReduceQuotas).not.toHaveBeenCalled();
  });

  /**
   * A delete that does not record what it destroyed is not a reviewable audit trail. The survey join is
   * a means to the file cleanup, not part of the row, so it must not ride along into the audit payload.
   */
  test("returns the deleted row for the audit trail, without the survey join", async () => {
    runTransaction(deletedRow({ data: { q1: "answer" }, singleUseId: "sui_1" }));

    const returned = await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(returned).toStrictEqual({
      id: RESPONSE_ID,
      finished: true,
      surveyId: "svy_1",
      data: { q1: "answer" },
      meta: {},
      displayId: null,
      singleUseId: "sui_1",
    });
    expect(returned).not.toHaveProperty("survey");
  });

  test("deletes the linked display inside the same transaction", async () => {
    runTransaction(deletedRow({ displayId: "cldp_1" }));

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(mockDeleteDisplay).toHaveBeenCalledWith("cldp_1", expect.anything());
  });

  /**
   * Ordering, asserted rather than assumed: inside the transaction a rollback would leave a live
   * response pointing at deleted objects. The cleanup is queued in the transaction and its storage rows
   * are drained only after the commit, as the batch delete does.
   */
  test("queues cleanup in the transaction and drains it only after commit", async () => {
    const order: string[] = [];
    mockTxDelete.mockResolvedValue(deletedRow({ data: { screenshots: ["https://s/a.png"] } }));
    mockTxSurvey.mockResolvedValue({
      blocks: [],
      questions: [],
      workspaceId: "ws_1",
      workspace: { organizationId: "org_1" },
    });
    mockEnqueue.mockResolvedValue({ drainNowIds: ["cln-1"] });
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const out = await fn({ response: { delete: mockTxDelete }, survey: { findUnique: mockTxSurvey } });
      order.push("commit");
      return out;
    });
    mockDrain.mockImplementation(() => {
      order.push("cleanup");
      return Promise.resolve({ done: 1, again: 0, failed: 0 });
    });

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(order).toStrictEqual(["commit", "cleanup"]);
    expect(mockEnqueue).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org_1",
      workspaceId: "ws_1",
      surveys: [{ surveyId: "svy_1", responseIds: [RESPONSE_ID], fileUrls: ["https://s/a.png"] }],
    });
    expect(mockDrain).toHaveBeenCalledWith({ ids: ["cln-1"] });
  });

  // The answer of an upload element since deleted from the survey sits under an id no longer in the set.
  // Its key is filed under the response's own survey, which is what makes this delete's to remove.
  test("removes an upload left by a removed element of the response's own survey", async () => {
    const ownFile = "/storage/ws_1/private/surveys/svy_1/elements/removed/a.png";
    runTransaction(deletedRow({ data: { removed: [ownFile] } }));

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(mockEnqueue).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org_1",
      workspaceId: "ws_1",
      surveys: [{ surveyId: "svy_1", responseIds: [RESPONSE_ID], fileUrls: [ownFile] }],
    });
  });

  // A Signature answer is one URL string (ADR 0023); the element id decides it is a delete target.
  test("removes the signature image of the response's own survey and element", async () => {
    const ownSignature = "/storage/ws_1/private/surveys/svy_1/elements/signature/s--fid--abc.png";
    runTransaction(deletedRow({ data: { signature: ownSignature } }));

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(mockEnqueue).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org_1",
      workspaceId: "ws_1",
      surveys: [{ surveyId: "svy_1", responseIds: [RESPONSE_ID], fileUrls: [ownSignature] }],
    });
  });

  test("removes the signature image left by an element since deleted from the survey", async () => {
    const orphan = "/storage/ws_1/private/surveys/svy_1/elements/removed-signature/s--fid--abc.png";
    runTransaction(deletedRow({ data: { "removed-signature": orphan } }));

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(mockEnqueue).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org_1",
      workspaceId: "ws_1",
      surveys: [{ surveyId: "svy_1", responseIds: [RESPONSE_ID], fileUrls: [orphan] }],
    });
  });

  // Changing a Signature to Free text keeps the id, so the PNG sits under a live text element and is
  // still this response's to remove.
  test("removes the signature image of an element since retyped to Free text", async () => {
    const retyped = "/storage/ws_1/private/surveys/svy_1/elements/text/s--fid--abc.png";
    runTransaction(deletedRow({ data: { text: retyped } }));

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(mockEnqueue).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org_1",
      workspaceId: "ws_1",
      surveys: [{ surveyId: "svy_1", responseIds: [RESPONSE_ID], fileUrls: [retyped] }],
    });
  });

  test("never removes a signature URL from another survey or element, or one pasted into another text answer", async () => {
    runTransaction(
      deletedRow({
        data: {
          signature: "/storage/ws_1/private/surveys/svy_other/elements/signature/s--fid--abc.png",
          text: "/storage/ws_1/private/surveys/svy_1/elements/signature/s--fid--abc.png",
        },
      })
    );

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(mockEnqueue).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org_1",
      workspaceId: "ws_1",
      surveys: [{ surveyId: "svy_1", responseIds: [RESPONSE_ID], fileUrls: [] }],
    });
  });

  test("queues no files when the response held no files", async () => {
    runTransaction(deletedRow());

    await deleteScopedResponse(RESPONSE_ID, SCOPE);

    expect(mockEnqueue).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org_1",
      workspaceId: "ws_1",
      surveys: [{ surveyId: "svy_1", responseIds: [RESPONSE_ID], fileUrls: [] }],
    });
  });

  /**
   * A failed cleanup must not report a failed delete: the row is already gone and the caller's
   * request succeeded. Orphaned objects are a storage problem, logged loudly. The audit row still comes
   * back — the delete happened, so the trail must record it even though cleanup did not finish.
   */
  test("still succeeds when storage cleanup fails, and still returns the audit row", async () => {
    runTransaction(deletedRow({ data: { screenshots: ["https://s/a.png"] } }));
    mockEnqueue.mockResolvedValue({ drainNowIds: ["cln-1"] });
    mockDrain.mockRejectedValue(new Error("storage down"));

    await expect(deleteScopedResponse(RESPONSE_ID, SCOPE)).resolves.toMatchObject({ id: RESPONSE_ID });
  });

  test("answers once the cleanup wait runs out, leaving a stalled drain's rows to the drain job", async () => {
    vi.useFakeTimers();
    try {
      runTransaction(deletedRow({ data: { screenshots: ["https://s/a.png"] } }));
      mockEnqueue.mockResolvedValue({ drainNowIds: ["cln-1"] });
      // Storage accepted the connection and never answers.
      mockDrain.mockReturnValue(new Promise(() => {}));

      const result = deleteScopedResponse(RESPONSE_ID, SCOPE);
      await vi.advanceTimersByTimeAsync(POST_COMMIT_DRAIN_WAIT_MS);

      await expect(result).resolves.toMatchObject({ id: RESPONSE_ID });
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * A scoped delete matching nothing raises P2025, and that has to become the error the shared mapper
   * renders as the *same* 403 a pre-flight rejection produces — otherwise a foreign id is
   * distinguishable from a nonexistent one.
   */
  test("turns a P2025 into ResourceNotFoundError, before anything can wrap it", async () => {
    const { Prisma } = await import("@formbricks/database/prisma");
    const KnownRequestError = Prisma.PrismaClientKnownRequestError as unknown as new (
      message: string,
      code: string
    ) => Error;
    mockTransaction.mockRejectedValue(new KnownRequestError("no rows", "P2025"));

    await expect(deleteScopedResponse(RESPONSE_ID, SCOPE)).rejects.toBeInstanceOf(ResourceNotFoundError);
  });
});
