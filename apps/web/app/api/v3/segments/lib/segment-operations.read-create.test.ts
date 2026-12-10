import { beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError } from "@formbricks/types/errors";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  ContactDirectoryMissingError,
  withWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { assertNewSegmentFilters } from "@/modules/ee/contacts/segments/lib/segment-write-rules";
import { createSharedSegment } from "@/modules/ee/contacts/segments/lib/segments";
import {
  access,
  actor,
  directoryId,
  filtersA,
  organizationId,
  problem,
  readableWorkspaceId,
  segmentId,
  segmentResource,
  storedSegment,
  visibleSurveyWhere,
  workspaceId,
} from "./__fixtures__/segment-operations";
import {
  SegmentFilterKeyGoneError,
  authorize,
  failure,
  lockAddedFilterReferences,
  readSegmentForReader,
  readableLinkedWorkspaceIds,
  referenceProblem,
  resolveActor,
} from "./segment-operation-shared";
import { createV3Segment, getV3Segment } from "./segment-operations";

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

describe("getV3Segment", () => {
  const call = () => getV3Segment({ ...baseContext, contactDirectoryId: directoryId, segmentId });

  test("returns the segment as the caller may see it, uncached", async () => {
    vi.mocked(readSegmentForReader).mockResolvedValue(segmentResource);

    const response = await call();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await response.json()).data).toEqual(segmentResource);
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
    vi.mocked(createSharedSegment).mockResolvedValue(storedSegment);
    vi.mocked(readSegmentForReader).mockResolvedValue(segmentResource);
  });

  test("creates the segment in the transaction, audits it and answers 201 with its location", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await call(auditLog);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(
      `/api/v3/contact-directories/${directoryId}/segments/${segmentId}`
    );
    expect((await response.json()).data).toEqual(segmentResource);
    expect(authorize).toHaveBeenCalledWith(directoryId, "write", expect.anything());
    expect(referenceProblem).toHaveBeenCalledWith(filtersA, [], directoryId, expect.anything());
    expect(assertNewSegmentFilters).toHaveBeenCalledWith(filtersA, {
      workspaceScope: [workspaceId],
      actor,
      visibleSurveyWhere,
      directoryId,
    });
    expect(withWorkspaceDirectory).toHaveBeenCalledWith(workspaceId, expect.any(Function), {
      expectedDirectoryId: directoryId,
    });
    expect(lockAddedFilterReferences).toHaveBeenCalledWith(tx, filtersA, [], directoryId);
    expect(createSharedSegment).toHaveBeenCalledWith(tx, {
      directoryId,
      workspaceId,
      title: "VIPs",
      description: undefined,
      filters: filtersA,
    });
    expect(auditLog).toEqual({ organizationId, targetId: segmentId, newObject: storedSegment });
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
    vi.mocked(lockAddedFilterReferences).mockRejectedValue(new SegmentFilterKeyGoneError([issue]));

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
