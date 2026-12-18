import { beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError, OperationNotAllowedError } from "@formbricks/types/errors";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  ContactDirectoryMissingError,
  withWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { SegmentSurveysChangedError } from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  TARGETS_UNWRITABLE_SURVEYS_MESSAGE,
  hasUnwritableTargetedSurveys,
  prepareEditedSegmentFilters,
} from "@/modules/ee/contacts/segments/lib/segment-write-rules";
import {
  deleteSegment,
  getSurveyIdsTargetedThroughNesting,
  lockSegmentsNestingSegment,
  lockSharedSegmentOfDirectory,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import {
  access,
  actor,
  directoryId,
  filtersA,
  filtersB,
  organizationId,
  problem,
  readableWorkspaceId,
  segmentId,
  segmentResource,
  storedSegment,
  surveyId,
  updatedAt,
  visibleSurveyWhere,
  workspaceId,
} from "./__fixtures__/segment-operations";
import {
  authorize,
  failure,
  lockAddedFilterReferences,
  readSegmentForReader,
  readStoredSegment,
  readableLinkedWorkspaceIds,
  referenceProblem,
  resolveActor,
} from "./segment-operation-shared";
import { deleteV3Segment, patchV3Segment } from "./segment-operations";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({ prisma: {} }));

vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn() })) },
}));

// What the operations share is unit-tested in `segment-operation-shared.test.ts`; its IO is the seam
// here, while the refusal mapping, audit recording and validation answers stay real.
vi.mock("./segment-operation-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./segment-operation-shared")>()),
  authorize: vi.fn(),
  resolveActor: vi.fn(),
  readableLinkedWorkspaceIds: vi.fn(),
  readSegmentForReader: vi.fn(),
  readStoredSegment: vi.fn(),
  referenceProblem: vi.fn(),
  lockAddedFilterReferences: vi.fn(),
  failure: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/contact-directory-contents", () => ({
  requireV3ContactDirectoryContentsWrite: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/auth", () => ({ getV3AuthorizationActor: vi.fn() }));
vi.mock("@/app/api/v3/surveys/visibility-context", () => ({ resolveV3SurveyTargetingActor: vi.fn() }));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedWorkspaceIdsAmong: vi.fn() }));
vi.mock("@/lib/survey/visibility/predicate", () => ({ buildVisibleSurveyWhere: vi.fn() }));
vi.mock("./visible-segments", () => ({ serializeV3SegmentsForReader: vi.fn() }));
vi.mock("./filter-references", () => ({
  findV3SegmentFilterReferenceIssues: vi.fn(),
  lockV3SegmentFilterReferences: vi.fn(),
}));
// The transaction that holds the workspace on the directory is proven by the integration suite.
vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  withWorkspaceDirectory: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/segments/lib/segment-write-rules", () => ({
  TARGETS_UNWRITABLE_SURVEYS_MESSAGE:
    "This segment targets surveys you can't edit, so you can't change it. Copy it to change your own survey's targeting.",
  assertNewSegmentFilters: vi.fn(),
  hasUnwritableTargetedSurveys: vi.fn(),
  prepareEditedSegmentFilters: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/segments/lib/segments", () => ({
  createSharedSegment: vi.fn(),
  deleteSegment: vi.fn(),
  getSurveyIdsTargetedThroughNesting: vi.fn(),
  lockSegmentsNestingSegment: vi.fn(),
  lockSharedSegmentOfDirectory: vi.fn(),
  updateSegment: vi.fn(),
  selectSegment: {},
  selectSegmentForWorkspaces: vi.fn(),
  transformPrismaSegment: vi.fn(),
}));

const tx = { marker: "tx" } as never;

const baseContext = {
  authentication: { type: "session" } as never,
  requestId: "req_1",
  instance: `/api/v3/contact-directories/${directoryId}/segments`,
};

const runTransaction = () =>
  vi
    .mocked(withWorkspaceDirectory)
    .mockImplementation(async (_ws, write) => write(tx, { id: directoryId, matchingKey: "email" }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(authorize).mockResolvedValue(access);
  vi.mocked(resolveActor).mockResolvedValue({ actor, visibleSurveyWhere });
  vi.mocked(readableLinkedWorkspaceIds).mockResolvedValue([workspaceId, readableWorkspaceId]);
  vi.mocked(referenceProblem).mockResolvedValue(null);
  vi.mocked(failure).mockImplementation(() => new Response(null, { status: 500 }));
});

describe("patchV3Segment", () => {
  const before = { ...storedSegment, title: "Before lock" };
  const after = { ...storedSegment, title: "Renamed" };
  const call = (body: Record<string, unknown>, auditLog?: TV3AuditLog) =>
    patchV3Segment({
      ...baseContext,
      ...(auditLog && { auditLog }),
      contactDirectoryId: directoryId,
      segmentId,
      body: body,
    });

  beforeEach(() => {
    runTransaction();
    vi.mocked(readStoredSegment).mockImplementation((_id, _dir, client) =>
      Promise.resolve(client ? before : storedSegment)
    );
    vi.mocked(hasUnwritableTargetedSurveys).mockResolvedValue(false);
    vi.mocked(getSurveyIdsTargetedThroughNesting).mockResolvedValue([]);
    vi.mocked(lockSharedSegmentOfDirectory).mockResolvedValue(true);
    vi.mocked(updateSegment).mockResolvedValue(after);
    vi.mocked(readSegmentForReader).mockResolvedValue(segmentResource);
  });

  test("renames under the segment lock, audits before and after, and answers 200", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await call({ title: "Renamed" }, auditLog);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(segmentResource);
    expect(readStoredSegment).toHaveBeenCalledWith(segmentId, directoryId);
    expect(referenceProblem).not.toHaveBeenCalled();
    expect(getSurveyIdsTargetedThroughNesting).not.toHaveBeenCalled();
    expect(hasUnwritableTargetedSurveys).toHaveBeenCalledWith(storedSegment.surveys, {
      workspaceScope: [workspaceId],
      actor,
      visibleSurveyWhere,
    });
    expect(prepareEditedSegmentFilters).not.toHaveBeenCalled();
    expect(lockSharedSegmentOfDirectory).toHaveBeenCalledWith(tx, segmentId, directoryId);
    expect(readStoredSegment).toHaveBeenCalledWith(segmentId, directoryId, tx);
    expect(lockAddedFilterReferences).not.toHaveBeenCalled();
    expect(lockSegmentsNestingSegment).not.toHaveBeenCalled();
    expect(updateSegment).toHaveBeenCalledWith(
      segmentId,
      { title: "Renamed" },
      { connectedSurveyIds: storedSegment.surveys },
      tx
    );
    expect(auditLog).toEqual({ organizationId, targetId: segmentId, oldObject: before, newObject: after });
    expect(readSegmentForReader).toHaveBeenCalledWith(segmentId, {
      readableWorkspaceIds: [workspaceId, readableWorkspaceId],
      directoryId,
      visibleSurveyWhere,
    });
  });

  test("passes the gate's refusal through", async () => {
    const refusal = new Response(null, { status: 403 });
    vi.mocked(authorize).mockResolvedValue(refusal);
    await expect(call({ title: "Renamed" })).resolves.toBe(refusal);
    expect(readStoredSegment).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for an unknown or foreign segment", async () => {
    vi.mocked(readStoredSegment).mockResolvedValue(null);
    const { status, body } = await problem(await call({ title: "Renamed" }));
    expect(status).toBe(403);
    expect(body.code).toBe("forbidden");
    expect(updateSegment).not.toHaveBeenCalled();
  });

  test("answers 409 naming the current updatedAt when the precondition is stale", async () => {
    const { status, body } = await problem(
      await call({ title: "Renamed", expectedUpdatedAt: "2026-04-01T00:00:00.000Z" })
    );

    expect(status).toBe(409);
    expect(body.details).toEqual({
      expectedUpdatedAt: "2026-04-01T00:00:00.000Z",
      currentUpdatedAt: updatedAt.toISOString(),
    });
    expect(body.detail).toContain(updatedAt.toISOString());
    expect(resolveActor).not.toHaveBeenCalled();
  });

  test("checks updatedAt in the write when the caller's precondition holds", async () => {
    // Same instant, written with an offset: the comparison is by time, not by string.
    const response = await call({ title: "Renamed", expectedUpdatedAt: "2026-05-01T12:00:00.000+02:00" });

    expect(response.status).toBe(200);
    expect(updateSegment).toHaveBeenCalledWith(
      segmentId,
      { title: "Renamed" },
      { connectedSurveyIds: storedSegment.surveys, expectedUpdatedAt: updatedAt },
      tx
    );
  });

  test("answers the segment as it is, writing nothing, when nothing changes", async () => {
    const response = await call({
      title: storedSegment.title,
      description: storedSegment.description,
      filters: structuredClone(filtersA),
    });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(segmentResource);
    expect(hasUnwritableTargetedSurveys).not.toHaveBeenCalled();
    expect(withWorkspaceDirectory).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a no-op on a segment gone before the read", async () => {
    vi.mocked(readSegmentForReader).mockResolvedValue(null);
    expect((await call({})).status).toBe(403);
  });

  test("changes the description alone", async () => {
    await call({ description: "New description" });
    expect(updateSegment).toHaveBeenCalledWith(
      segmentId,
      { description: "New description" },
      expect.anything(),
      tx
    );
  });

  test("a filter change is checked against the stored filters, nesting surveys and the key lock", async () => {
    vi.mocked(getSurveyIdsTargetedThroughNesting).mockResolvedValue([surveyId, "clsv0000000000000000000009"]);
    vi.mocked(prepareEditedSegmentFilters).mockResolvedValue(filtersB);

    const response = await call({ filters: filtersB });

    expect(response.status).toBe(200);
    expect(referenceProblem).toHaveBeenCalledWith(filtersB, filtersA, directoryId, expect.anything());
    expect(getSurveyIdsTargetedThroughNesting).toHaveBeenNthCalledWith(1, segmentId, undefined);
    expect(hasUnwritableTargetedSurveys).toHaveBeenCalledWith(
      [surveyId, "clsv0000000000000000000009"],
      expect.anything()
    );
    // Re-checked under the lock on the segments nesting it, before the reference locks.
    expect(lockSegmentsNestingSegment).toHaveBeenCalledWith(tx, segmentId, directoryId);
    expect(getSurveyIdsTargetedThroughNesting).toHaveBeenNthCalledWith(2, segmentId, tx);
    expect(hasUnwritableTargetedSurveys).toHaveBeenCalledTimes(2);
    // ENG-7797: the re-check's survey lookups read through the write's transaction too.
    expect(hasUnwritableTargetedSurveys).toHaveBeenNthCalledWith(
      2,
      [surveyId, "clsv0000000000000000000009"],
      expect.anything(),
      tx
    );
    expect(vi.mocked(lockSegmentsNestingSegment).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(getSurveyIdsTargetedThroughNesting).mock.invocationCallOrder[1]
    );
    expect(vi.mocked(hasUnwritableTargetedSurveys).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(lockAddedFilterReferences).mock.invocationCallOrder[0]
    );
    expect(prepareEditedSegmentFilters).toHaveBeenCalledWith(filtersB, storedSegment, {
      workspaceScope: [workspaceId],
      actor,
      visibleSurveyWhere,
      segmentId,
      readableWorkspaceScope: [workspaceId, readableWorkspaceId],
      directoryId,
    });
    expect(lockAddedFilterReferences).toHaveBeenCalledWith(tx, filtersB, filtersA, directoryId);
    expect(updateSegment).toHaveBeenCalledWith(
      segmentId,
      { filters: filtersB },
      { connectedSurveyIds: storedSegment.surveys, expectedFilters: filtersA },
      tx
    );
  });

  test("refuses a filter change with 403 when the re-check under the lock finds an unwritable survey", async () => {
    vi.mocked(prepareEditedSegmentFilters).mockResolvedValue(filtersB);
    // Clear at the pre-check; a survey attached to a parent since then shows up under the lock.
    vi.mocked(hasUnwritableTargetedSurveys).mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const { status, body } = await problem(await call({ filters: filtersB }));

    expect(status).toBe(403);
    expect(body.detail).toBe(TARGETS_UNWRITABLE_SURVEYS_MESSAGE);
    expect(lockAddedFilterReferences).not.toHaveBeenCalled();
    expect(updateSegment).not.toHaveBeenCalled();
  });

  test("answers 409 when locking the nesting segments deadlocks with another write", async () => {
    vi.mocked(prepareEditedSegmentFilters).mockResolvedValue(filtersB);
    vi.mocked(lockSegmentsNestingSegment).mockRejectedValue(new Error("deadlock detected"));

    const { status } = await problem(await call({ filters: filtersB }));

    expect(status).toBe(409);
    expect(updateSegment).not.toHaveBeenCalled();
  });

  test("answers the reference problem of a filter change before any write", async () => {
    const invalid = new Response(null, { status: 422 });
    vi.mocked(referenceProblem).mockResolvedValue(invalid);

    await expect(call({ filters: filtersB })).resolves.toBe(invalid);
    expect(hasUnwritableTargetedSurveys).not.toHaveBeenCalled();
    expect(withWorkspaceDirectory).not.toHaveBeenCalled();
  });

  test("answers 403 when the segment targets surveys the caller can't write", async () => {
    vi.mocked(hasUnwritableTargetedSurveys).mockResolvedValue(true);

    const { status, body } = await problem(await call({ title: "Renamed" }));

    expect(status).toBe(403);
    expect(body.detail).toBe(TARGETS_UNWRITABLE_SURVEYS_MESSAGE);
    expect(withWorkspaceDirectory).not.toHaveBeenCalled();
  });

  test("answers 409 when the segment is no longer lockable as a shared segment of the directory", async () => {
    vi.mocked(lockSharedSegmentOfDirectory).mockResolvedValue(false);

    const { status, body } = await problem(await call({ title: "Renamed" }));

    expect(status).toBe(409);
    expect(body.detail).toBe("The segment changed since it was read. Re-read the segment and retry.");
    expect(updateSegment).not.toHaveBeenCalled();
  });

  test("answers 409 when the locked segment can't be read back", async () => {
    vi.mocked(readStoredSegment).mockImplementation((_id, _dir, client) =>
      Promise.resolve(client ? null : storedSegment)
    );
    expect((await call({ title: "Renamed" })).status).toBe(409);
    expect(updateSegment).not.toHaveBeenCalled();
  });

  test("answers a write that lost the race (guards in the WHERE) as 409", async () => {
    vi.mocked(updateSegment).mockRejectedValue(new SegmentSurveysChangedError());
    expect((await call({ title: "Renamed" })).status).toBe(409);
  });

  test("answers a write rule's refusal of the edited filters as 422", async () => {
    vi.mocked(prepareEditedSegmentFilters).mockRejectedValue(new InvalidInputError("Survey not visible"));

    const { status, body } = await problem(await call({ filters: filtersB }));

    expect(status).toBe(422);
    expect(body.detail).toBe("Survey not visible");
  });

  test("answers the uniform 403 when the segment is gone after the write", async () => {
    vi.mocked(readSegmentForReader).mockResolvedValue(null);
    expect((await call({ title: "Renamed" })).status).toBe(403);
  });

  test("maps anything unexpected", async () => {
    const error = new Error("boom");
    vi.mocked(hasUnwritableTargetedSurveys).mockRejectedValue(error);

    expect((await call({ title: "Renamed" })).status).toBe(500);
    expect(failure).toHaveBeenCalledWith(error, "update", expect.anything(), expect.anything());
  });
});

describe("deleteV3Segment", () => {
  const call = (auditLog?: TV3AuditLog) =>
    deleteV3Segment({
      ...baseContext,
      ...(auditLog && { auditLog }),
      contactDirectoryId: directoryId,
      segmentId,
    });

  beforeEach(() => {
    runTransaction();
    vi.mocked(lockSharedSegmentOfDirectory).mockResolvedValue(true);
    vi.mocked(deleteSegment).mockResolvedValue(storedSegment);
  });

  test("deletes under the segment lock, audits it and answers 204", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await call(auditLog);

    expect(response.status).toBe(204);
    expect(authorize).toHaveBeenCalledWith(directoryId, "write", expect.anything());
    expect(withWorkspaceDirectory).toHaveBeenCalledWith(workspaceId, expect.any(Function), {
      expectedDirectoryId: directoryId,
    });
    expect(lockSharedSegmentOfDirectory).toHaveBeenCalledWith(tx, segmentId, directoryId);
    expect(deleteSegment).toHaveBeenCalledWith(segmentId, tx);
    expect(auditLog).toEqual({ organizationId, targetId: segmentId, oldObject: storedSegment });
  });

  test("passes the gate's refusal through", async () => {
    const refusal = new Response(null, { status: 403 });
    vi.mocked(authorize).mockResolvedValue(refusal);
    await expect(call()).resolves.toBe(refusal);
    expect(withWorkspaceDirectory).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for an unknown, foreign or private segment, deleting nothing", async () => {
    const auditLog = {} as TV3AuditLog;
    vi.mocked(lockSharedSegmentOfDirectory).mockResolvedValue(false);

    const { status, body } = await problem(await call(auditLog));

    expect(status).toBe(403);
    expect(body.code).toBe("forbidden");
    expect(deleteSegment).not.toHaveBeenCalled();
    expect(auditLog).toEqual({});
  });

  test("answers a segment in use as 409 segment_in_use", async () => {
    vi.mocked(deleteSegment).mockRejectedValue(new OperationNotAllowedError("Segment is used by surveys"));

    const { status, body } = await problem(await call());

    expect(status).toBe(409);
    expect(body).toEqual(
      expect.objectContaining({ code: "segment_in_use", detail: "Segment is used by surveys" })
    );
  });

  test("answers the uniform 403 when the workspace left the directory", async () => {
    vi.mocked(withWorkspaceDirectory).mockRejectedValue(new ContactDirectoryMissingError());
    expect((await call()).status).toBe(403);
  });

  test("maps anything unexpected", async () => {
    const error = new Error("boom");
    vi.mocked(deleteSegment).mockRejectedValue(error);

    expect((await call()).status).toBe(500);
    expect(failure).toHaveBeenCalledWith(error, "delete", expect.anything(), expect.anything());
  });
});
