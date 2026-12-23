import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { InvalidInputError } from "@formbricks/types/errors";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { requireV3ContactDirectoryContentsWrite } from "@/app/api/v3/lib/contact-directory-contents";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { resolveV3SurveyTargetingActor } from "@/app/api/v3/surveys/visibility-context";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import {
  SEGMENT_TITLE_TAKEN_ERROR_MESSAGE,
  SegmentSurveysChangedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { TARGETS_UNWRITABLE_SURVEYS_MESSAGE } from "@/modules/ee/contacts/segments/lib/segment-write-rules";
import {
  selectSegmentForWorkspaces,
  transformPrismaSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import {
  access,
  actor,
  directoryId,
  filtersA as filters,
  organizationId,
  storedSegment as segment,
  segmentId,
  segmentResource,
  visibleSurveyWhere,
} from "./__fixtures__/segment-operations";
import { findV3SegmentFilterReferenceIssues, lockV3SegmentFilterReferences } from "./filter-references";
import {
  SegmentFilterKeyGoneError,
  SegmentTargetsUnwritableSurveysError,
  SegmentWriteContendedError,
  asContendedOnDeadlock,
  authorize,
  failure,
  invalidSegment,
  lockAddedFilterReferences,
  readSegmentForReader,
  readStoredSegment,
  readableLinkedWorkspaceIds,
  recordAudit,
  referenceProblem,
  refusalResponse,
  resolveActor,
} from "./segment-operation-shared";
import { serializeV3SegmentsForReader } from "./visible-segments";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    workspace: { findMany: vi.fn() },
    segment: { findFirst: vi.fn() },
  },
}));

// The gate (any linked workspace, licence, then the write budget) is proven by
// `contact-directories/lib/contents.integration.test.ts`; here it is the seam.
vi.mock("@/app/api/v3/lib/contact-directory-contents", () => ({
  requireV3ContactDirectoryContentsWrite: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/auth", () => ({ getV3AuthorizationActor: vi.fn() }));
vi.mock("@/app/api/v3/lib/errors", () => ({ mapV3ThrownError: vi.fn() }));
vi.mock("@/app/api/v3/surveys/visibility-context", () => ({ resolveV3SurveyTargetingActor: vi.fn() }));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedWorkspaceIdsAmong: vi.fn() }));
vi.mock("@/lib/survey/visibility/predicate", () => ({ buildVisibleSurveyWhere: vi.fn() }));
vi.mock("@/modules/ee/contacts/segments/lib/segments", () => ({
  selectSegment: { id: true, marker: "selectSegment" },
  selectSegmentForWorkspaces: vi.fn(),
  transformPrismaSegment: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/segments/lib/segment-write-rules", () => ({
  TARGETS_UNWRITABLE_SURVEYS_MESSAGE: "targets unwritable surveys",
}));
vi.mock("./visible-segments", () => ({ serializeV3SegmentsForReader: vi.fn() }));
vi.mock("./filter-references", () => ({
  findV3SegmentFilterReferenceIssues: vi.fn(),
  lockV3SegmentFilterReferences: vi.fn(),
}));

const context = {
  authentication: { type: "session" } as never,
  requestId: "req_1",
  instance: "/api/v3/contact-directories/x/segments",
};
const issue = {
  name: "filters.0.resource.root.contactAttributeKey",
  reason: "gone",
  code: "invalid_reference" as const,
  identifier: "plan",
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("recordAudit", () => {
  test("does nothing without an audit log", () => {
    expect(() => recordAudit(undefined, organizationId, segmentId, { newObject: segment })).not.toThrow();
  });

  test("records the target and only the objects given", () => {
    const auditLog = { oldObject: "untouched" } as unknown as TV3AuditLog;
    recordAudit(auditLog, organizationId, segmentId, { newObject: segment });
    expect(auditLog).toEqual({
      organizationId,
      targetId: segmentId,
      oldObject: "untouched",
      newObject: segment,
    });

    const deleteLog = {} as TV3AuditLog;
    recordAudit(deleteLog, organizationId, segmentId, { oldObject: segment });
    expect(deleteLog).toEqual({ organizationId, targetId: segmentId, oldObject: segment });
  });
});

describe("authorize", () => {
  test("passes the level, request id and instance to the gate", async () => {
    vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(access);
    await expect(authorize(directoryId, "write", context)).resolves.toBe(access);
    expect(requireV3ContactDirectoryContentsWrite).toHaveBeenCalledWith(
      context.authentication,
      directoryId,
      "write",
      "req_1",
      context.instance
    );
  });
});

describe("resolveActor", () => {
  test("returns the caller's actor and the surveys it may see", async () => {
    vi.mocked(resolveV3SurveyTargetingActor).mockResolvedValue(actor);
    vi.mocked(buildVisibleSurveyWhere).mockReturnValue(visibleSurveyWhere);

    await expect(resolveActor(context.authentication, organizationId)).resolves.toEqual({
      actor,
      visibleSurveyWhere,
    });
    expect(resolveV3SurveyTargetingActor).toHaveBeenCalledWith(context.authentication, organizationId);
    expect(buildVisibleSurveyWhere).toHaveBeenCalledWith(actor);
  });
});

describe("readableLinkedWorkspaceIds", () => {
  test("fails closed to the writable workspaces without an authorization actor", async () => {
    vi.mocked(getV3AuthorizationActor).mockReturnValue(null);
    await expect(readableLinkedWorkspaceIds(context.authentication, access)).resolves.toBe(
      access.workspaceIds
    );
    expect(lookupAuthorizedWorkspaceIdsAmong).not.toHaveBeenCalled();
  });

  test("unions the writable and readable linked workspaces, deduplicated, in code-unit order", async () => {
    const authorizationActor = { type: "user", id: "u" } as const;
    vi.mocked(getV3AuthorizationActor).mockReturnValue(authorizationActor);
    // The `findMany` mocks return `select` projections. `{ partial: true }` can't type those, because array elements must still be full rows, so they are cast.
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([
      { id: "ws_a" },
      { id: "ws_B" },
      { id: "ws_Z" },
    ] as never);
    vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mockImplementation(async (_actor, _perm, candidates) =>
      (await candidates).filter((id) => id !== "ws_Z")
    );

    const ids = await readableLinkedWorkspaceIds(context.authentication, {
      ...access,
      workspaceIds: ["ws_a", "ws_C"],
    });

    // Upper case sorts before lower case by code unit; localeCompare would give ws_a, ws_B, ws_C.
    expect(ids).toEqual(["ws_B", "ws_C", "ws_a"]);
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: { contactDirectoryId: directoryId },
      select: { id: true },
    });
    expect(vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mock.calls[0].slice(0, 2)).toEqual([
      authorizationActor,
      "read",
    ]);
  });
});

describe("readSegmentForReader", () => {
  const reader = {
    readableWorkspaceIds: access.workspaceIds,
    directoryId,
    visibleSurveyWhere,
  };

  test("returns null for a segment the reader can't see as a shared segment of the directory", async () => {
    vi.mocked(selectSegmentForWorkspaces, { partial: true }).mockReturnValue({ id: true });
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);

    await expect(readSegmentForReader(segmentId, reader)).resolves.toBeNull();
    expect(prisma.segment.findFirst).toHaveBeenCalledWith({
      where: { id: segmentId, directoryId, isPrivate: false },
      select: { id: true },
    });
    expect(selectSegmentForWorkspaces).toHaveBeenCalledWith(
      reader.readableWorkspaceIds,
      reader.visibleSurveyWhere
    );
    expect(serializeV3SegmentsForReader).not.toHaveBeenCalled();
  });

  test("serializes the row as the reader sees it", async () => {
    const row = { id: segmentId };
    vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValue(row);
    vi.mocked(serializeV3SegmentsForReader).mockResolvedValue([segmentResource]);

    await expect(readSegmentForReader(segmentId, reader)).resolves.toBe(segmentResource);
    expect(serializeV3SegmentsForReader).toHaveBeenCalledWith([row], reader);
  });
});

describe("readStoredSegment", () => {
  test("reads through the given transaction and transforms the row", async () => {
    const tx = { segment: { findFirst: vi.fn().mockResolvedValue({ id: segmentId }) } };
    vi.mocked(transformPrismaSegment).mockReturnValue(segment);

    await expect(readStoredSegment(segmentId, directoryId, tx as never)).resolves.toBe(segment);
    expect(tx.segment.findFirst).toHaveBeenCalledWith({
      where: { id: segmentId, directoryId, isPrivate: false },
      select: { id: true, marker: "selectSegment" },
    });
    expect(prisma.segment.findFirst).not.toHaveBeenCalled();
  });

  test("defaults to prisma and answers null for a missing segment", async () => {
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);
    await expect(readStoredSegment(segmentId, directoryId)).resolves.toBeNull();
    expect(transformPrismaSegment).not.toHaveBeenCalled();
  });
});

describe("invalidSegment", () => {
  test("answers 422 with the invalid params when given", async () => {
    const response = invalidSegment(context, "bad", [issue]);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual(
      expect.objectContaining({
        code: "unprocessable_content",
        detail: "bad",
        instance: context.instance,
        invalid_params: [issue],
      })
    );
  });

  test("omits invalid_params when none are given", async () => {
    const body = await invalidSegment(context, "bad").json();
    expect(body).not.toHaveProperty("invalid_params");
    expect(body.detail).toBe("bad");
  });
});

describe("lockAddedFilterReferences", () => {
  const tx = { marker: "tx" } as never;

  test("resolves when every added key is still there", async () => {
    vi.mocked(lockV3SegmentFilterReferences).mockResolvedValue([]);
    await expect(lockAddedFilterReferences(tx, filters, [], directoryId)).resolves.toBeUndefined();
    expect(lockV3SegmentFilterReferences).toHaveBeenCalledWith(tx, filters, [], directoryId);
  });

  test("throws the keys deleted since the check", async () => {
    vi.mocked(lockV3SegmentFilterReferences).mockResolvedValue([issue]);
    const error = await lockAddedFilterReferences(tx, filters, [], directoryId).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SegmentFilterKeyGoneError);
    expect(error).toMatchObject({ issues: [issue], name: "SegmentFilterKeyGoneError" });
  });
});

describe("asContendedOnDeadlock", () => {
  test("answers a deadlock as SegmentWriteContendedError and passes anything else through", async () => {
    await expect(asContendedOnDeadlock(() => Promise.resolve(1))).resolves.toBe(1);
    await expect(
      asContendedOnDeadlock(() => Promise.reject(new Error("deadlock detected")))
    ).rejects.toBeInstanceOf(SegmentWriteContendedError);
    const other = new Error("boom");
    await expect(asContendedOnDeadlock(() => Promise.reject(other))).rejects.toBe(other);
  });

  test("lockAddedFilterReferences answers a deadlock in the reference locks as contended", async () => {
    vi.mocked(lockV3SegmentFilterReferences).mockRejectedValue(new Error("SQLSTATE 40P01"));
    await expect(
      lockAddedFilterReferences({ marker: "tx" } as never, filters, [], directoryId)
    ).rejects.toBeInstanceOf(SegmentWriteContendedError);
  });
});

describe("refusalResponse", () => {
  test("answers a key gone mid-write as the 422 naming it", async () => {
    const response = refusalResponse(new SegmentFilterKeyGoneError([issue]), context);
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.detail).toBe("The segment's filters failed validation");
    expect(body.invalid_params).toEqual([issue]);
  });

  test("answers a contended write as 409", () => {
    const response = refusalResponse(new SegmentWriteContendedError(), context);
    expect(response.status).toBe(409);
  });

  test("answers an unwritable survey found under the write's locks as the pre-check's 403", async () => {
    const response = refusalResponse(new SegmentTargetsUnwritableSurveysError(), context);
    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe(TARGETS_UNWRITABLE_SURVEYS_MESSAGE);
  });

  test("answers a taken title as 409 segment_title_taken", async () => {
    const response = refusalResponse(new InvalidInputError(SEGMENT_TITLE_TAKEN_ERROR_MESSAGE), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(
      expect.objectContaining({
        code: "segment_title_taken",
        detail: "A segment with this title already exists in this contact directory.",
      })
    );
  });

  test("answers any other invalid input as 422 with its message", async () => {
    const response = refusalResponse(new InvalidInputError("Survey not found"), context);
    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Survey not found");
  });

  test("answers a segment that changed under the write as 409", async () => {
    const response = refusalResponse(new SegmentSurveysChangedError(), context);
    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "The segment changed since it was read. Re-read the segment and retry."
    );
  });

  test("answers a workspace that left the directory as the uniform 403", async () => {
    const response = refusalResponse(new ContactDirectoryMissingError(), context);
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("forbidden");
  });

  test("rethrows anything else", () => {
    const error = new Error("boom");
    expect(() => refusalResponse(error, context)).toThrow(error);
  });
});

describe("failure", () => {
  test("maps through mapV3ThrownError with the operation name", () => {
    const mapped = new Response(null, { status: 500 });
    vi.mocked(mapV3ThrownError).mockReturnValue(mapped);
    const log = { error: vi.fn() } as never;
    const error = new Error("boom");

    expect(failure(error, "create", context, log)).toBe(mapped);
    expect(mapV3ThrownError).toHaveBeenCalledWith(error, {
      log,
      requestId: "req_1",
      instance: context.instance,
      operation: "segments.create",
    });
  });
});

describe("referenceProblem", () => {
  test("answers null when every added reference is the directory's", async () => {
    vi.mocked(findV3SegmentFilterReferenceIssues).mockResolvedValue([]);
    await expect(referenceProblem(filters, [], directoryId, context)).resolves.toBeNull();
    expect(findV3SegmentFilterReferenceIssues).toHaveBeenCalledWith(filters, [], directoryId);
  });

  test("answers 422 naming each bad reference", async () => {
    vi.mocked(findV3SegmentFilterReferenceIssues).mockResolvedValue([issue]);
    const response = await referenceProblem(filters, [], directoryId, context);
    expect(response?.status).toBe(422);
    const body = await response?.json();
    expect(body.detail).toBe("The segment's filters failed validation");
    expect(body.invalid_params).toEqual([issue]);
  });
});
