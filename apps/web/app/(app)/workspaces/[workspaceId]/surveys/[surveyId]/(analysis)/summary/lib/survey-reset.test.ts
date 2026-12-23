import {
  TDeletedRow,
  TResetSurveyRow,
  deletedRows,
  fileUploadElement,
  organizationId,
  otherSurveyId,
  resetSurveyRow,
  scopedUrl,
  signatureElement,
  storageUrl,
  surveyId,
  workspaceId,
} from "./__mocks__/survey-reset.mock";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { logger } from "@formbricks/logger";
import { DatabaseError } from "@formbricks/types/errors";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { deleteResponsesAndDisplaysForSurvey } from "./survey";

vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn(),
}));
vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({ drainDeletionCleanups: vi.fn() }));
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_STORAGE_CONFIGURED: true,
}));

/**
 * A reset's transaction: the survey row first, then one `DELETE` per batch until one returns nothing.
 * The cleanup inserts are recorded so a test can read back exactly what was queued.
 */
const makeResetTx = ({
  survey = resetSurveyRow([fileUploadElement]),
  batches,
  stragglers = [],
  tenants = ["dir-a", "dir-b"],
}: {
  survey?: TResetSurveyRow | null;
  /** What each keyset batch picks, in order; once they run out, a batch picks nothing. */
  batches: TDeletedRow[][];
  /** What the final unbatched sweep deletes. */
  stragglers?: TDeletedRow[];
  tenants?: string[];
}) => {
  const queue = batches.map((batch) =>
    batch.map((row) => ({ createdAt: "2026-01-01 00:00:00", deleted: true, ...row }))
  );
  const queryRaw = vi.fn((strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("FOR KEY SHARE")) return Promise.resolve(survey ? [survey] : []);
    if (text.includes("WITH picked")) return Promise.resolve(queue.shift() ?? []);
    return Promise.resolve(stragglers.map(({ id, data }) => ({ id, data })));
  });
  let nextId = 0;
  return {
    $queryRaw: queryRaw,
    feedbackDirectory: { findMany: vi.fn().mockResolvedValue(tenants.map((id) => ({ id }))) },
    display: { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
    deletionCleanup: {
      createManyAndReturn: vi.fn(({ data }: { data: unknown[] }) =>
        Promise.resolve(data.map(() => ({ id: `cln-${++nextId}` })))
      ),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
};
type TResetTx = ReturnType<typeof makeResetTx>;

const runReset = (tx: TResetTx) => {
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
  return deleteResponsesAndDisplaysForSurvey(surveyId);
};

/**
 * The survey each `DELETE` on responses is scoped to, whatever its aliases or shape: the value bound to the
 * `surveyId = ?` that follows `DELETE FROM "Response"`, or `undefined` when the delete has none. A
 * `surveyId` check only in a CTE before the delete doesn't count.
 */
const responseDeleteScopes = (tx: TResetTx) =>
  tx.$queryRaw.mock.calls
    .map((args) => {
      const text = (args[0] as unknown as string[]).join("?");
      const start = text.indexOf('DELETE FROM "Response"');
      if (start === -1) return null;
      const returning = text.indexOf("RETURNING", start);
      const clause = text.slice(start, returning === -1 ? undefined : returning);
      const match = /(?:\w+\.)?"surveyId"\s*=\s*\?/.exec(clause);
      if (!match) return undefined;
      const placeholder = text.slice(0, start + match.index + match[0].length).split("?").length - 2;
      return args[1 + placeholder];
    })
    .filter((scope) => scope !== null);

const queryText = (tx: TResetTx, call: number) =>
  (tx.$queryRaw.mock.calls[call][0] as unknown as string[]).join("?");

/** The keyset predicate a batch ran with: its bound values, or `[]` for the first batch. */
const cursorValues = (tx: TResetTx, call: number) =>
  ((tx.$queryRaw.mock.calls[call] as unknown[])[2] as Prisma.Sql).values;

const queuedFileKeys = (tx: TResetTx) =>
  tx.deletionCleanup.createManyAndReturn.mock.calls.flatMap(([{ data }]) =>
    (data as { fileKeys: string[] }[]).flatMap((row) => row.fileKeys)
  );

const queuedHubRows = (tx: TResetTx) =>
  tx.deletionCleanup.createMany.mock.calls.flatMap(
    ([{ data }]) =>
      data as { kind: string; responseIds: string[]; tenantIds: string[]; nextAttemptAt: Date }[]
  );

beforeEach(() => {
  vi.mocked(requestEmailAuditErasureRequired).mockReset().mockResolvedValue(undefined);
  vi.mocked(drainDeletionCleanups).mockReset().mockResolvedValue({ done: 0, again: 0, failed: 0 });
});

describe("deleteResponsesAndDisplaysForSurvey", () => {
  test("deletes in batches, then marks the audit and queues file and Hub cleanup for exactly the deleted rows", async () => {
    const firstBatch = deletedRows(500).map((row, index) => ({
      ...row,
      createdAt: `2026-01-01 00:00:${String(Math.floor(index / 10)).padStart(2, "0")}`,
      ...(index === 0
        ? { data: { [fileUploadElement.id]: [scopedUrl(fileUploadElement.id, "a.png")] } }
        : {}),
    }));
    const secondBatch = [
      {
        id: "late-1",
        createdAt: "2026-01-01 00:01:00",
        data: { [fileUploadElement.id]: [storageUrl("flat.png")] },
      },
    ];
    const tx = makeResetTx({ batches: [firstBatch, secondBatch] });

    await expect(runReset(tx)).resolves.toEqual({ deletedResponsesCount: 501, deletedDisplaysCount: 2 });

    // KEY SHARE, not UPDATE: it waits for a workspace/organization/survey delete but never for a response
    // insert. Every response delete, batched or the final sweep, is scoped to this survey; the rows they
    // return are the whole cleanup set.
    expect(queryText(tx, 0)).toContain("FOR KEY SHARE OF s");
    expect(queryText(tx, 0)).not.toContain("FOR UPDATE");
    const scopes = responseDeleteScopes(tx);
    expect(scopes.length).toBeGreaterThan(0);
    for (const scope of scopes) expect(scope).toBe(surveyId);
    // Keyset paging: the first batch starts at the beginning, each later one after the last row returned.
    expect(cursorValues(tx, 1)).toEqual([]);
    expect(cursorValues(tx, 2)).toEqual(["2026-01-01 00:00:49", "response-499"]);
    expect(cursorValues(tx, 3)).toEqual(["2026-01-01 00:01:00", "late-1"]);

    const deletedIds = [...firstBatch, ...secondBatch].map((row) => row.id);
    expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith({ responseIds: deletedIds }, tx);
    expect(queuedFileKeys(tx)).toEqual([scopedUrl(fileUploadElement.id, "a.png"), storageUrl("flat.png")]);

    expect(tx.feedbackDirectory.findMany).toHaveBeenCalledOnce();
    expect(tx.feedbackDirectory.findMany).toHaveBeenCalledWith({
      where: { organizationId },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    const hubRows = queuedHubRows(tx);
    expect(hubRows.map((row) => row.responseIds.length)).toEqual([...Array(5).fill(100), 1]);
    expect(hubRows.flatMap((row) => row.responseIds)).toEqual(deletedIds);
    expect(hubRows[0]).toMatchObject({
      kind: "hubResponses",
      tenantIds: ["dir-a", "dir-b"],
      surveyId,
      workspaceId,
    });
    expect(hubRows[0].nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    expect(tx.display.deleteMany).toHaveBeenCalledWith({ where: { surveyId } });
    expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["cln-1"] });
  });

  test("keeps deleting after a short batch, which a concurrent delete can cause mid-survey", async () => {
    const tx = makeResetTx({ batches: [deletedRows(2, "a"), deletedRows(1, "b")] });

    await expect(runReset(tx)).resolves.toMatchObject({ deletedResponsesCount: 3 });
    expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith({ responseIds: ["a-0", "a-1", "b-0"] }, tx);
  });

  test("sweeps by survey after the keyset, deleting a response an update moved behind the cursor", async () => {
    const moved = {
      id: "moved",
      data: { [fileUploadElement.id]: [scopedUrl(fileUploadElement.id, "m.png")] },
    };
    const tx = makeResetTx({ batches: [deletedRows(2, "a")], stragglers: [moved] });

    await expect(runReset(tx)).resolves.toMatchObject({ deletedResponsesCount: 3 });

    expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith(
      { responseIds: ["a-0", "a-1", "moved"] },
      tx
    );
    expect(queuedHubRows(tx).flatMap((row) => row.responseIds)).toEqual(["a-0", "a-1", "moved"]);
    expect(queuedFileKeys(tx)).toEqual([scopedUrl(fileUploadElement.id, "m.png")]);
  });

  test("passes over a picked row a concurrent delete already took, and pages past it", async () => {
    const tx = makeResetTx({
      batches: [
        [
          { id: "a-0", data: {} },
          { id: "gone", createdAt: "2026-01-01 00:00:05", deleted: false, data: null },
        ],
        [{ id: "b-0", createdAt: "2026-01-01 00:00:09", data: {} }],
      ],
    });

    await expect(runReset(tx)).resolves.toMatchObject({ deletedResponsesCount: 2 });

    expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith({ responseIds: ["a-0", "b-0"] }, tx);
    expect(queuedHubRows(tx).flatMap((row) => row.responseIds)).toEqual(["a-0", "b-0"]);
    // The cursor is the last row picked, taken or not.
    expect(cursorValues(tx, 2)).toEqual(["2026-01-01 00:00:05", "gone"]);
  });

  test("drains the queued files only after the transaction commits", async () => {
    const callOrder: string[] = [];
    const tx = makeResetTx({
      batches: [[{ id: "r1", data: { [fileUploadElement.id]: [scopedUrl(fileUploadElement.id, "a.png")] } }]],
    });
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
      const result = await callback(tx as never);
      callOrder.push("commit");
      return result;
    });
    vi.mocked(drainDeletionCleanups).mockImplementation(() => {
      callOrder.push("drain");
      return Promise.resolve({ done: 1, again: 0, failed: 0 });
    });

    await deleteResponsesAndDisplaysForSurvey(surveyId);

    expect(callOrder).toEqual(["commit", "drain"]);
  });

  // Which URLs a response owns is `collectResponseFileUrls`' rule, shared with every response delete: a
  // key filed under a survey belongs to that survey whatever answer holds it, and a flat key only counts
  // under a current File upload element.
  test("queues this survey's files, even under a removed element, and never another survey's", async () => {
    const removedElementId = "removed-upload-element";
    const ownFile = scopedUrl(fileUploadElement.id, "own.png");
    const ownUnderRemoved = scopedUrl(removedElementId, "orphan.png");
    const ownSignature = scopedUrl(signatureElement.id, "signature.png");
    const tx = makeResetTx({
      survey: resetSurveyRow([fileUploadElement, signatureElement]),
      batches: [
        [
          {
            id: "r1",
            data: {
              [fileUploadElement.id]: [
                ownFile,
                storageUrl("flat.png"),
                scopedUrl(fileUploadElement.id, "other.png", otherSurveyId),
                // Both decode to `surveys/{otherSurveyId}/…`, the key the delete path builds.
                storageUrl(`%73urveys/${otherSurveyId}/elements/${fileUploadElement.id}/encoded.png`),
                storageUrl(`surveys%2F${otherSurveyId}%2Felements%2F${fileUploadElement.id}%2Fslash.png`),
              ],
              [removedElementId]: [ownUnderRemoved, storageUrl("flat-under-removed.png")],
              [signatureElement.id]: ownSignature,
            },
          },
          { id: "r2", data: { [fileUploadElement.id]: "not-an-array", [signatureElement.id]: "" } },
          { id: "r3", data: { "free-text": scopedUrl(signatureElement.id, "pasted.png", otherSurveyId) } },
        ],
      ],
    });

    await runReset(tx);

    expect(queuedFileKeys(tx).sort()).toEqual(
      [ownFile, storageUrl("flat.png"), ownUnderRemoved, ownSignature].sort()
    );
  });

  // Forged answers can reach 10,000 URLs each: spreading a batch's URLs into one push() call throws a
  // RangeError past ~125k arguments, which would fail the reset for good.
  test("collects more than 125k file URLs from one batch", async () => {
    const perResponse = 10_000;
    const responseCount = 13;
    const tx = makeResetTx({
      batches: [
        Array.from({ length: responseCount }, (_, r) => ({
          id: `r${r}`,
          data: {
            [fileUploadElement.id]: Array.from({ length: perResponse }, (_file, i) =>
              scopedUrl(fileUploadElement.id, `f${r}-${i}.png`)
            ),
          },
        })),
      ],
    });

    await runReset(tx);

    expect(queuedFileKeys(tx)).toHaveLength(perResponse * responseCount);
  });

  test("still queues the files but no Hub cleanup when the organisation has no feedback directory", async () => {
    const tx = makeResetTx({
      batches: [[{ id: "r1", data: { [fileUploadElement.id]: [scopedUrl(fileUploadElement.id, "a.png")] } }]],
      tenants: [],
    });

    await runReset(tx);

    expect(requestEmailAuditErasureRequired).toHaveBeenCalledOnce();
    expect(queuedFileKeys(tx)).toEqual([scopedUrl(fileUploadElement.id, "a.png")]);
    expect(tx.deletionCleanup.createMany).not.toHaveBeenCalled();
  });

  test("marks and queues nothing when no response was deleted", async () => {
    const tx = makeResetTx({ batches: [] });

    await expect(runReset(tx)).resolves.toEqual({ deletedResponsesCount: 0, deletedDisplaysCount: 2 });

    expect(requestEmailAuditErasureRequired).not.toHaveBeenCalled();
    expect(tx.feedbackDirectory.findMany).not.toHaveBeenCalled();
    expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
    expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: [] });
  });

  test("deletes no response when the survey is already gone", async () => {
    const tx = makeResetTx({ survey: null, batches: [deletedRows(1)] });

    await expect(runReset(tx)).resolves.toMatchObject({ deletedResponsesCount: 0 });

    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(requestEmailAuditErasureRequired).not.toHaveBeenCalled();
  });

  test("rolls back the reset, queueing and draining nothing, when the audit erasure cannot be requested", async () => {
    const tx = makeResetTx({ batches: [deletedRows(1)] });
    vi.mocked(requestEmailAuditErasureRequired).mockRejectedValueOnce(new Error("audit unavailable"));

    await expect(runReset(tx)).rejects.toThrow("audit unavailable");

    expect(tx.deletionCleanup.createManyAndReturn).not.toHaveBeenCalled();
    expect(tx.deletionCleanup.createMany).not.toHaveBeenCalled();
    expect(tx.display.deleteMany).not.toHaveBeenCalled();
    expect(drainDeletionCleanups).not.toHaveBeenCalled();
  });

  test("runs the reset on its own execution budget rather than the client default (ENG-3285)", async () => {
    await runReset(makeResetTx({ batches: [] }));

    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 120_000 });
  });

  test("throws a DatabaseError for a known Prisma error, and drains nothing", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      })
    );

    await expect(deleteResponsesAndDisplaysForSurvey(surveyId)).rejects.toThrow(DatabaseError);
    expect(drainDeletionCleanups).not.toHaveBeenCalled();
  });

  test("rethrows any other error", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(new Error("boom"));

    await expect(deleteResponsesAndDisplaysForSurvey(surveyId)).rejects.toThrow("boom");
  });

  test("reports a committed reset as successful when the file drain fails", async () => {
    vi.mocked(drainDeletionCleanups).mockRejectedValue(new Error("storage down"));
    const loggerSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined);

    // The rows are committed and the files stay queued for the drain job, so the caller must not see a
    // failed reset it would retry.
    await expect(runReset(makeResetTx({ batches: [deletedRows(1)] }))).resolves.toEqual({
      deletedResponsesCount: 1,
      deletedDisplaysCount: 2,
    });
    expect(loggerSpy).toHaveBeenCalled();

    loggerSpy.mockRestore();
  });
});
