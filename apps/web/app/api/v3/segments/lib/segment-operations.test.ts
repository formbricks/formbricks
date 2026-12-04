import { beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError, OperationNotAllowedError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  ContactDirectoryMissingError,
  withWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { SegmentSurveysChangedError } from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  TARGETS_UNWRITABLE_SURVEYS_MESSAGE,
  assertNewSegmentFilters,
  hasUnwritableTargetedSurveys,
  prepareEditedSegmentFilters,
} from "@/modules/ee/contacts/segments/lib/segment-write-rules";
import type { TSegmentWithDirectory } from "@/modules/ee/contacts/segments/lib/segments";
import {
  createSharedSegment,
  deleteSegment,
  getSurveyIdsTargetedThroughNesting,
  lockSharedSegmentOfDirectory,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import {
  SegmentFilterKeyGoneError,
  authorize,
  failure,
  lockAddedAttributeKeys,
  readSegmentForReader,
  readStoredSegment,
  readableLinkedWorkspaceIds,
  referenceProblem,
  resolveActor,
} from "./segment-operation-shared";
import { createV3Segment, deleteV3Segment, getV3Segment, patchV3Segment } from "./segment-operations";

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
  lockAddedAttributeKeys: vi.fn(),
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
  lockV3SegmentFilterAttributeKeys: vi.fn(),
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
  lockSharedSegmentOfDirectory: vi.fn(),
  updateSegment: vi.fn(),
  selectSegment: {},
  selectSegmentForWorkspaces: vi.fn(),
  transformPrismaSegment: vi.fn(),
}));

const directoryId = "cldir000000000000000000001";
const organizationId = "clorg000000000000000000001";
const segmentId = "clseg000000000000000000001";
const workspaceId = "clws0000000000000000000001";
const readableWorkspaceId = "clws0000000000000000000002";
const actor = { userId: "u" } as never;
const visibleSurveyWhere = { visibility: "x" } as never;
const tx = { marker: "tx" } as never;

const access = {
  contactDirectoryId: directoryId,
  organizationId,
  matchingKey: "email" as const,
  workspaceIds: [workspaceId] as [string, ...string[]],
};

const baseContext = {
  authentication: { type: "session" } as never,
  requestId: "req_1",
  instance: `/api/v3/contact-directories/${directoryId}/segments`,
};

const filtersA = [
  {
    id: "f1",
    connector: null,
    resource: { id: "r1", root: { type: "attribute", contactAttributeKey: "plan" }, value: "pro" },
  },
] as unknown as TBaseFilters;
const filtersB = [
  {
    id: "f2",
    connector: null,
    resource: { id: "r2", root: { type: "attribute", contactAttributeKey: "role" }, value: "admin" },
  },
] as unknown as TBaseFilters;

const updatedAt = new Date("2026-05-01T10:00:00.000Z");
const stored = {
  id: segmentId,
  title: "VIPs",
  description: "Top customers",
  filters: filtersA,
  surveys: ["clsv0000000000000000000001"],
  updatedAt,
  directoryId,
} as unknown as TSegmentWithDirectory;
const resource = { id: segmentId, title: "VIPs" };

const runTransaction = () =>
  vi.mocked(withWorkspaceDirectory).mockImplementation(async (_ws, write) => write(tx, {} as never));

const problem = async (response: Response) => ({ status: response.status, body: await response.json() });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(authorize).mockResolvedValue(access);
  vi.mocked(resolveActor).mockResolvedValue({ actor, visibleSurveyWhere });
  vi.mocked(readableLinkedWorkspaceIds).mockResolvedValue([workspaceId, readableWorkspaceId]);
  vi.mocked(referenceProblem).mockResolvedValue(null);
  vi.mocked(failure).mockImplementation(() => new Response(null, { status: 500 }));
});

describe("getV3Segment", () => {
  const call = () => getV3Segment({ ...baseContext, contactDirectoryId: directoryId, segmentId });

  test("returns the segment as the caller may see it, uncached", async () => {
    vi.mocked(readSegmentForReader).mockResolvedValue(resource as never);

    const response = await call();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await response.json()).data).toEqual(resource);
    expect(authorize).toHaveBeenCalledWith(directoryId, "read", baseContext);
    expect(resolveActor).toHaveBeenCalledWith(baseContext.authentication, organizationId);
    expect(readSegmentForReader).toHaveBeenCalledWith(segmentId, {
      readableWorkspaceIds: [workspaceId],
      directoryId,
      visibleSurveyWhere,
    });
  });

  test("passes the gate's refusal through", async () => {
    const refusal = new Response(null, { status: 403 });
    vi.mocked(authorize).mockResolvedValue(refusal);

    await expect(call()).resolves.toBe(refusal);
    expect(readSegmentForReader).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a segment the caller can't see", async () => {
    vi.mocked(readSegmentForReader).mockResolvedValue(null);
    const { status, body } = await problem(await call());
    expect(status).toBe(403);
    expect(body.code).toBe("forbidden");
  });

  test("maps anything unexpected", async () => {
    const error = new Error("db down");
    vi.mocked(resolveActor).mockRejectedValue(error);

    const response = await call();

    expect(response.status).toBe(500);
    expect(failure).toHaveBeenCalledWith(error, "get", baseContext, expect.anything());
  });
});

describe("createV3Segment", () => {
  const body = { title: "VIPs", description: null, filters: filtersA };
  const call = (auditLog?: TV3AuditLog) =>
    createV3Segment({
      ...baseContext,
      ...(auditLog && { auditLog }),
      contactDirectoryId: directoryId,
      body: body,
    });

  beforeEach(() => {
    runTransaction();
    vi.mocked(createSharedSegment).mockResolvedValue(stored);
    vi.mocked(readSegmentForReader).mockResolvedValue(resource as never);
  });

  test("creates the segment in the transaction, audits it and answers 201 with its location", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await call(auditLog);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(
      `/api/v3/contact-directories/${directoryId}/segments/${segmentId}`
    );
    expect((await response.json()).data).toEqual(resource);
    expect(authorize).toHaveBeenCalledWith(directoryId, "write", expect.anything());
    expect(referenceProblem).toHaveBeenCalledWith(filtersA, [], directoryId, expect.anything());
    expect(assertNewSegmentFilters).toHaveBeenCalledWith(filtersA, {
      workspaceScope: [workspaceId],
      actor,
      visibleSurveyWhere,
    });
    expect(withWorkspaceDirectory).toHaveBeenCalledWith(workspaceId, expect.any(Function), {
      expectedDirectoryId: directoryId,
    });
    expect(lockAddedAttributeKeys).toHaveBeenCalledWith(tx, filtersA, [], directoryId);
    expect(createSharedSegment).toHaveBeenCalledWith(tx, {
      directoryId,
      workspaceId,
      title: "VIPs",
      description: undefined,
      filters: filtersA,
    });
    expect(auditLog).toEqual({ organizationId, targetId: segmentId, newObject: stored });
    // Answered across every linked workspace the caller can read, not only the writable ones.
    expect(readSegmentForReader).toHaveBeenCalledWith(segmentId, {
      readableWorkspaceIds: [workspaceId, readableWorkspaceId],
      directoryId,
      visibleSurveyWhere,
    });
  });

  test("passes the gate's refusal through", async () => {
    const refusal = new Response(null, { status: 429 });
    vi.mocked(authorize).mockResolvedValue(refusal);
    await expect(call()).resolves.toBe(refusal);
    expect(referenceProblem).not.toHaveBeenCalled();
  });

  test("answers the reference problem before any write", async () => {
    const invalid = new Response(null, { status: 422 });
    vi.mocked(referenceProblem).mockResolvedValue(invalid);

    await expect(call()).resolves.toBe(invalid);
    expect(assertNewSegmentFilters).not.toHaveBeenCalled();
    expect(withWorkspaceDirectory).not.toHaveBeenCalled();
  });

  test("answers a write rule's refusal (invalid input) as 422, without writing", async () => {
    vi.mocked(assertNewSegmentFilters).mockRejectedValue(new InvalidInputError("Survey not found"));

    const { status, body: problemBody } = await problem(await call());

    expect(status).toBe(422);
    expect(problemBody.detail).toBe("Survey not found");
    expect(withWorkspaceDirectory).not.toHaveBeenCalled();
  });

  test("answers a key deleted mid-write as the 422 naming it", async () => {
    const issue = {
      name: "filters.0.resource.root.contactAttributeKey",
      reason: "Contact attribute key 'plan' was not found in this contact directory",
      code: "invalid_reference" as const,
      identifier: "plan",
    };
    vi.mocked(lockAddedAttributeKeys).mockRejectedValue(new SegmentFilterKeyGoneError([issue]));

    const { status, body: problemBody } = await problem(await call());

    expect(status).toBe(422);
    expect(problemBody.invalid_params).toEqual([issue]);
    expect(createSharedSegment).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 when the workspace left the directory", async () => {
    vi.mocked(withWorkspaceDirectory).mockRejectedValue(new ContactDirectoryMissingError());
    expect((await call()).status).toBe(403);
  });

  test("answers the uniform 403 when the segment is gone before it is read back", async () => {
    const auditLog = {} as TV3AuditLog;
    vi.mocked(readSegmentForReader).mockResolvedValue(null);

    const { status, body: problemBody } = await problem(await call(auditLog));

    expect(status).toBe(403);
    expect(problemBody.code).toBe("forbidden");
    // Committed, so still audited.
    expect(auditLog.targetId).toBe(segmentId);
  });

  test("maps an unexpected refusal through failure", async () => {
    const error = new Error("boom");
    vi.mocked(createSharedSegment).mockRejectedValue(error);

    expect((await call()).status).toBe(500);
    expect(failure).toHaveBeenCalledWith(error, "create", expect.anything(), expect.anything());
  });

  test("keeps a description", async () => {
    await createV3Segment({
      ...baseContext,
      contactDirectoryId: directoryId,
      body: { ...body, description: "Top customers" },
    });
    expect(createSharedSegment).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ description: "Top customers" })
    );
  });
});

describe("patchV3Segment", () => {
  const before = { ...stored, title: "Before lock" };
  const after = { ...stored, title: "Renamed" };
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
    vi.mocked(readStoredSegment).mockImplementation(async (_id, _dir, client) => (client ? before : stored));
    vi.mocked(hasUnwritableTargetedSurveys).mockResolvedValue(false);
    vi.mocked(getSurveyIdsTargetedThroughNesting).mockResolvedValue([]);
    vi.mocked(lockSharedSegmentOfDirectory).mockResolvedValue(true);
    vi.mocked(updateSegment).mockResolvedValue(after);
    vi.mocked(readSegmentForReader).mockResolvedValue(resource as never);
  });

  test("renames under the segment lock, audits before and after, and answers 200", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await call({ title: "Renamed" }, auditLog);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(resource);
    expect(readStoredSegment).toHaveBeenCalledWith(segmentId, directoryId);
    expect(referenceProblem).not.toHaveBeenCalled();
    expect(getSurveyIdsTargetedThroughNesting).not.toHaveBeenCalled();
    expect(hasUnwritableTargetedSurveys).toHaveBeenCalledWith(stored.surveys, {
      workspaceScope: [workspaceId],
      actor,
      visibleSurveyWhere,
    });
    expect(prepareEditedSegmentFilters).not.toHaveBeenCalled();
    expect(lockSharedSegmentOfDirectory).toHaveBeenCalledWith(tx, segmentId, directoryId);
    expect(readStoredSegment).toHaveBeenCalledWith(segmentId, directoryId, tx);
    expect(lockAddedAttributeKeys).not.toHaveBeenCalled();
    expect(updateSegment).toHaveBeenCalledWith(
      segmentId,
      { title: "Renamed" },
      { connectedSurveyIds: stored.surveys },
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
      { connectedSurveyIds: stored.surveys, expectedUpdatedAt: updatedAt },
      tx
    );
  });

  test("answers the segment as it is, writing nothing, when nothing changes", async () => {
    const response = await call({
      title: stored.title,
      description: stored.description,
      filters: structuredClone(filtersA),
    });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(resource);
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
    vi.mocked(getSurveyIdsTargetedThroughNesting).mockResolvedValue([
      "clsv0000000000000000000001",
      "clsv0000000000000000000009",
    ]);
    vi.mocked(prepareEditedSegmentFilters).mockResolvedValue(filtersB);

    const response = await call({ filters: filtersB });

    expect(response.status).toBe(200);
    expect(referenceProblem).toHaveBeenCalledWith(filtersB, filtersA, directoryId, expect.anything());
    expect(getSurveyIdsTargetedThroughNesting).toHaveBeenCalledWith(segmentId);
    expect(hasUnwritableTargetedSurveys).toHaveBeenCalledWith(
      ["clsv0000000000000000000001", "clsv0000000000000000000009"],
      expect.anything()
    );
    expect(prepareEditedSegmentFilters).toHaveBeenCalledWith(filtersB, stored, {
      workspaceScope: [workspaceId],
      actor,
      visibleSurveyWhere,
      segmentId,
      readableWorkspaceScope: [workspaceId, readableWorkspaceId],
    });
    expect(lockAddedAttributeKeys).toHaveBeenCalledWith(tx, filtersB, filtersA, directoryId);
    expect(updateSegment).toHaveBeenCalledWith(
      segmentId,
      { filters: filtersB },
      { connectedSurveyIds: stored.surveys, expectedFilters: filtersA },
      tx
    );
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
    vi.mocked(readStoredSegment).mockImplementation(async (_id, _dir, client) => (client ? null : stored));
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
    vi.mocked(deleteSegment).mockResolvedValue(stored);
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
    expect(auditLog).toEqual({ organizationId, targetId: segmentId, oldObject: stored });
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
