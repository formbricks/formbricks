import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { can } from "@/lib/authorization";
import { lockSurveyVisibility, reconcileSurveyRelationships } from "@/lib/authzed/survey";
import { deleteLostSurveyCollaboratorsBeforeCommit } from "@/lib/authzed/survey-collaborators";
import { unlinkSurveyCreatives } from "@/modules/ee/creatives/lib/linked-creatives";
import { getAuthorizedV3Survey } from "../authorization";
import { findCreativeBlockers, findSurveyOutboundBlockers } from "./blockers";
import { applyCollaboratorsDiff, findRefusedCollaborators, getSurveyCollaborators } from "./collaborators";
import { getSurveyVisibilityImpact } from "./impact";
import { changeV3SurveyVisibility, getV3SurveyVisibility } from "./operations";

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    survey: { findUniqueOrThrow: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() })) },
}));
vi.mock("@/app/api/v3/lib/audit", () => ({ queueV3AuditLog: vi.fn(), skipV3AuditLog: vi.fn() }));
vi.mock("@/modules/ee/creatives/lib/linked-creatives", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/creatives/lib/linked-creatives")>()),
  unlinkSurveyCreatives: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/auth", () => ({
  getV3AuthorizationActor: (authentication: { apiKeyId?: string; user?: { id: string } } | null) =>
    authentication?.user ? { id: authentication.user.id, type: "user" } : { id: "key_1", type: "apiKey" },
}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/lib/authzed/survey", () => ({
  lockSurveyVisibility: vi.fn(),
  reconcileSurveyRelationships: vi.fn(),
}));
vi.mock("@/lib/authzed/survey-collaborators", () => ({ deleteLostSurveyCollaboratorsBeforeCommit: vi.fn() }));
vi.mock("./collaborators", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./collaborators")>()),
  applyCollaboratorsDiff: vi.fn(),
  lockCollaboratorRoutes: vi.fn(),
  findRefusedCollaborators: vi.fn(),
  getSurveyCollaborators: vi.fn(),
}));
vi.mock("../authorization", () => ({ getAuthorizedV3Survey: vi.fn() }));
vi.mock("./blockers", () => ({ findCreativeBlockers: vi.fn(), findSurveyOutboundBlockers: vi.fn() }));
vi.mock("./impact", () => ({ getSurveyVisibilityImpact: vi.fn() }));

const SURVEY_ID = "clsv1234567890123456789012";
const requestId = "req_1";
const instance = `/api/v3/surveys/${SURVEY_ID}/visibility`;
const session = { expires: "2026-12-01", user: { id: "user_1" } } as never;
const apiKey = { apiKeyId: "key_1" } as never;

const row = (overrides: Record<string, unknown> = {}) => ({
  id: SURVEY_ID,
  ownerId: "user_1",
  visibility: "workspace",
  visibilityChangedAt: null,
  visibilityChangedById: null,
  visibilityProjectedVersion: 2,
  visibilityVersion: 2,
  workspaceId: "ws_1",
  teamCollaborators: [],
  userCollaborators: [],
  ...overrides,
});

const enabled = {
  actorContext: { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "user_1" },
  gates: { entitled: true, ready: true },
  ownerName: "Ada",
};

const authorize = (survey = row(), visibility: unknown = enabled) =>
  vi.mocked(getAuthorizedV3Survey).mockResolvedValue({
    authResult: { organizationId: "org_1", workspaceId: "ws_1" },
    response: null,
    survey,
    visibility,
  } as never);

/** Run the transaction against a stored row that becomes `after` once the UPDATE has run. */
const store = (before: ReturnType<typeof row>, after = before) => {
  const tx = {
    $executeRaw: vi.fn(),
    survey: { findUniqueOrThrow: vi.fn().mockResolvedValueOnce(before).mockResolvedValueOnce(after) },
  };
  vi.mocked(prisma.$transaction).mockImplementation(((run: (value: typeof tx) => unknown) =>
    Promise.resolve(run(tx))) as never);
  return tx;
};

const post = (body: unknown, authentication = session, auditLog: Record<string, unknown> = {}) =>
  changeV3SurveyVisibility({
    auditLog: auditLog as never,
    authentication,
    body,
    instance,
    requestId,
    surveyId: SURVEY_ID,
  });

beforeEach(() => {
  vi.resetAllMocks();
  authorize();
  vi.mocked(can).mockResolvedValue(true);
  vi.mocked(findSurveyOutboundBlockers).mockResolvedValue([]);
  vi.mocked(findCreativeBlockers).mockResolvedValue([]);
  vi.mocked(unlinkSurveyCreatives).mockResolvedValue([]);
  vi.mocked(findRefusedCollaborators).mockResolvedValue([]);
  vi.mocked(getSurveyCollaborators).mockResolvedValue([]);
  vi.mocked(getSurveyVisibilityImpact).mockResolvedValue({ memberCount: 3, responseCount: 7 });
  vi.mocked(reconcileSurveyRelationships).mockResolvedValue({ passes: 1, status: "projected" });
  vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "user_1", name: "Ada" } as never);
});

describe("POST …/visibility", () => {
  test("400 for a body with an unknown key, marked unsupported_field", async () => {
    const response = await post({ visibility: "restricted", owner: "someone" });

    expect(response.status).toBe(400);
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({ code: "unsupported_field" }),
    ]);
  });

  test("400 for an unknown value", async () => {
    expect((await post({ visibility: "secret" })).status).toBe(400);
  });

  test("403 forbidden for an API key, before the survey is even looked up (K-4)", async () => {
    const response = await post({ visibility: "restricted" }, apiKey);

    expect(response.status).toBe(403);
    expect((await readJson(response)).code).toBe("forbidden");
    expect(getAuthorizedV3Survey).not.toHaveBeenCalled();
  });

  test("403 forbidden, the shared body, for a survey the caller cannot see", async () => {
    vi.mocked(getAuthorizedV3Survey).mockResolvedValue({
      response: new Response(null, { status: 403 }),
    } as never);

    expect((await post({ visibility: "restricted" })).status).toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test.each([
    ["the marker is unset", { ...enabled, gates: { entitled: false, ready: false } }],
    ["the organization lacks the entitlement", { ...enabled, gates: { entitled: false, ready: true } }],
  ])("403 visibility_not_enabled when %s", async (_label, visibility) => {
    authorize(row(), visibility);

    const response = await post({ visibility: "restricted" });

    expect(response.status).toBe(403);
    expect((await readJson(response)).code).toBe("visibility_not_enabled");
  });

  test("403 forbidden for someone who sees the survey but may not change it (R-10)", async () => {
    vi.mocked(can).mockResolvedValue(false);

    const response = await post({ visibility: "restricted" });

    expect(can).toHaveBeenCalledWith({ id: "user_1", type: "user" }, "survey.change_visibility", {
      id: SURVEY_ID,
      type: "survey",
    });
    expect((await readJson(response)).code).toBe("forbidden");
  });

  test("409 with details.blockers while connections depend on the survey", async () => {
    const blockers = [{ id: "wh_1", name: "Zapier", type: "webhook" }];
    vi.mocked(findSurveyOutboundBlockers).mockResolvedValue(blockers as never);
    const tx = store(row());

    const auditLog: Record<string, unknown> = {};

    const response = await post({ visibility: "restricted" }, session, auditLog);

    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({
      code: "visibility_blocked_by_connections",
      details: { blockers },
    });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    // The refusal is audited against this survey, not an unknown target.
    expect(auditLog).toMatchObject({ organizationId: "org_1", targetId: SURVEY_ID });
  });

  test("409 names the creatives read under the lock a creative link takes, not those read before it", async () => {
    // Before the lock: a webhook, and a creative relinked elsewhere since. Under it: a creative just linked.
    vi.mocked(findSurveyOutboundBlockers).mockResolvedValue([
      { id: "wh_1", name: "Zapier", type: "webhook" },
      { id: "cr_old", name: "Relinked tab", type: "creative" },
    ]);
    vi.mocked(findCreativeBlockers).mockResolvedValue([{ id: "cr_new", name: "New tab", type: "creative" }]);
    const tx = store(row());

    const response = await post({ visibility: "restricted" });

    expect(response.status).toBe(409);
    expect((await readJson(response)).details?.blockers).toEqual([
      { id: "wh_1", name: "Zapier", type: "webhook" },
      { id: "cr_new", name: "New tab", type: "creative" },
    ]);
    expect(lockSurveyVisibility).toHaveBeenCalledWith(tx, SURVEY_ID);
    expect(findCreativeBlockers).toHaveBeenCalledWith(tx, SURVEY_ID, "ws_1");
    expect(unlinkSurveyCreatives).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  test("restricting unlinks the survey's archived creatives with it, and audits each as the same caller", async () => {
    const after = row({ visibility: "restricted", visibilityChangedById: "user_1", visibilityVersion: 3 });
    const tx = store(row(), after);
    vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue({
      ...after,
      visibilityProjectedVersion: 3,
    } as never);
    vi.mocked(unlinkSurveyCreatives).mockResolvedValue([{ id: "cr_archived", name: "Old tab" }]);
    const auditLog = { userId: "user_1", userType: "user", apiUrl: instance };

    const response = await post({ visibility: "restricted" }, session, auditLog);

    expect(response.status).toBe(200);
    expect(unlinkSurveyCreatives).toHaveBeenCalledWith(tx, {
      surveyId: SURVEY_ID,
      workspaceId: "ws_1",
      include: "archived",
    });
    expect(queueV3AuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        organizationId: "org_1",
        action: "updated",
        targetType: "creative",
        targetId: "cr_archived",
        status: "success",
        oldObject: { surveyId: SURVEY_ID },
        newObject: { surveyId: null },
      }),
      requestId,
      expect.anything()
    );
  });

  test("granting workspace visibility re-checks no creative and unlinks none", async () => {
    store(row({ visibility: "restricted" }), row({ visibilityVersion: 3 }));
    vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue(
      row({ visibilityProjectedVersion: 3, visibilityVersion: 3 }) as never
    );

    expect((await post({ visibility: "workspace" })).status).toBe(200);
    expect(findCreativeBlockers).not.toHaveBeenCalled();
    expect(unlinkSurveyCreatives).not.toHaveBeenCalled();
  });

  test("422 for an ownerless survey, even with blockers", async () => {
    vi.mocked(findSurveyOutboundBlockers).mockResolvedValue([{ id: "wh_1", name: "x", type: "webhook" }]);
    store(row({ ownerId: null }));

    const auditLog: Record<string, unknown> = {};

    const response = await post({ visibility: "restricted" }, session, auditLog);

    expect(response.status).toBe(422);
    expect((await readJson(response)).code).toBe("visibility_change_not_allowed");
    expect(auditLog).toMatchObject({ organizationId: "org_1", targetId: SURVEY_ID });
  });

  test("200 no-op writes nothing, projects nothing, and is not audited", async () => {
    const tx = store(row());
    const auditLog = {};

    const response = await post({ visibility: "workspace" }, session, auditLog);

    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({
      data: { changedAt: null, changedBy: null, pending: null, version: 2, visibility: "workspace" },
    });
    expect(lockSurveyVisibility).toHaveBeenCalledWith(tx, SURVEY_ID);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(reconcileSurveyRelationships).not.toHaveBeenCalled();
    expect(skipV3AuditLog).toHaveBeenCalledWith(auditLog);
  });

  test("a restriction answers 200 even when the graph has not caught up, with pending restricted", async () => {
    const after = row({ visibility: "restricted", visibilityChangedById: "user_1", visibilityVersion: 3 });
    const tx = store(row(), after);
    vi.mocked(reconcileSurveyRelationships).mockResolvedValue({
      attempts: 3,
      code: "authzed_unavailable",
      retryable: true,
      status: "failed",
    });
    vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue(after as never);
    const auditLog: Record<string, unknown> = {};

    const response = await post({ visibility: "restricted" }, session, auditLog);

    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({
      data: {
        changedBy: { id: "user_1", name: "Ada", type: "user" },
        pending: "restricted",
        version: 3,
        visibility: "restricted",
      },
    });
    // Stored without touching `updatedAt`, and fenced by the per-survey lock taken first.
    const [strings] = tx.$executeRaw.mock.calls[0] as [TemplateStringsArray];
    expect(strings.join("?")).toContain('"visibilityVersion" = "visibilityVersion" + 1');
    expect(strings.join("?")).not.toContain("updated_at");
    expect(auditLog).toMatchObject({
      newObject: { version: 3, visibility: "restricted" },
      oldObject: { version: 2, visibility: "workspace" },
      status: "success",
    });
  });

  test("audits the previous state read under the lock, not the one the authorization read saw", async () => {
    // Authorized against workspace v2; another request restricted it (v3, projected) before the lock.
    const underLock = row({ visibility: "restricted", visibilityProjectedVersion: 3, visibilityVersion: 3 });
    const stored = row({ visibility: "workspace", visibilityProjectedVersion: 3, visibilityVersion: 4 });
    store(underLock, stored);
    vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue({
      ...stored,
      visibilityProjectedVersion: 4,
    } as never);
    const auditLog: Record<string, unknown> = {};

    const response = await post({ visibility: "workspace" }, session, auditLog);

    expect(response.status).toBe(200);
    expect(auditLog).toMatchObject({
      newObject: { version: 4, visibility: "workspace" },
      oldObject: { version: 3, visibility: "restricted" },
    });
  });

  test("a grant answers 200 only once the graph acknowledged this exact version", async () => {
    const stored = row({ visibility: "workspace", visibilityVersion: 4, visibilityProjectedVersion: 3 });
    store(row({ visibility: "restricted", visibilityProjectedVersion: 3, visibilityVersion: 3 }), stored);
    vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue({
      ...stored,
      visibilityProjectedVersion: 4,
    } as never);

    const response = await post({ visibility: "workspace" });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toMatchObject({ pending: null, visibility: "workspace" });
  });

  test("503 projection_pending for a grant the graph did not acknowledge in-request; retry is safe", async () => {
    const stored = row({ visibility: "workspace", visibilityVersion: 4, visibilityProjectedVersion: 3 });
    store(row({ visibility: "restricted", visibilityProjectedVersion: 3, visibilityVersion: 3 }), stored);
    vi.mocked(reconcileSurveyRelationships).mockResolvedValue({
      attempts: 3,
      code: "authzed_unavailable",
      retryable: true,
      status: "failed",
    });
    vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue(stored as never);

    const response = await post({ visibility: "workspace" });

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect((await readJson(response)).code).toBe("projection_pending");
  });

  test("requesting the pending value again re-attempts the projection without a new version or audit", async () => {
    const pendingGrant = row({
      visibility: "workspace",
      visibilityVersion: 4,
      visibilityProjectedVersion: 3,
    });
    const tx = store(pendingGrant);
    vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue({
      ...pendingGrant,
      visibilityProjectedVersion: 4,
    } as never);
    const auditLog = {};

    const response = await post({ visibility: "workspace" }, session, auditLog);

    expect(response.status).toBe(200);
    expect(lockSurveyVisibility).toHaveBeenCalledWith(tx, SURVEY_ID);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(reconcileSurveyRelationships).toHaveBeenCalledWith([SURVEY_ID]);
    expect(skipV3AuditLog).toHaveBeenCalledWith(auditLog);
  });
});

describe("POST …/visibility with collaborators (ENG-8432)", () => {
  const cuid = (index: number) => `cl${String(index).padStart(23, "0")}`;
  const person = (index: number, permission = "read") => ({ type: "user", id: cuid(index), permission });
  const list = (length: number) => Array.from({ length }, (_, index) => person(index));
  const restricted = (overrides: Record<string, unknown> = {}) =>
    row({ visibility: "restricted", visibilityProjectedVersion: 2, visibilityVersion: 2, ...overrides });
  const save = (collaborators: unknown, body: Record<string, unknown> = {}) =>
    post({ visibility: "restricted", collaborators, expectedVersion: 2, ...body });

  test("takes 100 collaborators and answers 422 naming the limit for 101, before looking the survey up", async () => {
    store(restricted(), restricted({ visibilityVersion: 3, visibilityProjectedVersion: 3 }));
    vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue(
      restricted({ visibilityVersion: 3, visibilityProjectedVersion: 3 }) as never
    );
    expect((await save(list(100))).status).toBe(200);
    vi.mocked(getAuthorizedV3Survey).mockClear();

    const over = await save(list(101));

    expect(over.status).toBe(422);
    expect(await readJson(over)).toMatchObject({
      code: "survey_collaborator_limit_reached",
      details: { limit: 100 },
    });
    expect(getAuthorizedV3Survey).not.toHaveBeenCalled();
  });

  test.each([
    ["no expectedVersion", { expectedVersion: undefined }, [person(1)], "expectedVersion"],
    ["the same person twice", {}, [person(1), person(1, "write")], "collaborators.1.id"],
    ["an unknown level", {}, [person(1, "manage")], "collaborators.0.permission"],
    ["an API key", {}, [{ ...person(1), type: "apiKey" }], "collaborators.0.type"],
  ])("400 for %s", async (_label, body, collaborators, name) => {
    const response = await save(collaborators, body);

    expect(response.status).toBe(400);
    expect((await readJson(response)).invalid_params).toEqual([expect.objectContaining({ name })]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("a restriction that is blocked stores no collaborators either", async () => {
    vi.mocked(findSurveyOutboundBlockers).mockResolvedValue([{ id: "wh_1", name: "x", type: "webhook" }]);
    const tx = store(row());

    expect((await save([person(1)])).status).toBe(409);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(applyCollaboratorsDiff).not.toHaveBeenCalled();
    expect(deleteLostSurveyCollaboratorsBeforeCommit).not.toHaveBeenCalled();
  });

  test("a team or member the database refused mid-save answers 422, not 500", async () => {
    store(restricted(), restricted());
    vi.mocked(applyCollaboratorsDiff).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", {
        clientVersion: "7",
        code: "P2003",
        meta: { constraint: "SurveyUserCollaborator_route" },
      })
    );

    const response = await save([person(1)]);

    expect([response.status, (await readJson(response)).code]).toEqual([422, "survey_collaborators_refused"]);
  });
});

describe("GET …/visibility", () => {
  test("describes the state, what a change would do, and what may be requested", async () => {
    vi.mocked(findSurveyOutboundBlockers).mockResolvedValue([
      { id: "wf_1", name: "Notify", type: "workflow" },
    ]);

    const response = await getV3SurveyVisibility({
      authentication: session,
      instance,
      requestId,
      surveyId: SURVEY_ID,
    });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toEqual({
      access: { canManageVisibility: true, via: "workspace" },
      allowedTargets: [],
      blockers: [{ id: "wf_1", name: "Notify", type: "workflow" }],
      callerIsOwner: true,
      collaborators: [],
      id: SURVEY_ID,
      impact: { memberCount: 3, responseCount: 7 },
      owner: { name: "Ada" },
      pending: null,
      version: 2,
      visibility: "workspace",
    });
  });

  test.each([
    ["workspace", ["restricted"]],
    ["restricted", ["workspace"]],
  ] as const)(
    "reports a %s survey in its initial projection as never changed and not pending",
    async (visibility, allowedTargets) => {
      authorize(row({ visibility, visibilityProjectedVersion: -1, visibilityVersion: 0 }));

      const response = await getV3SurveyVisibility({
        authentication: session,
        instance,
        requestId,
        surveyId: SURVEY_ID,
      });

      expect(response.status).toBe(200);
      expect((await readJson(response)).data).toMatchObject({
        allowedTargets,
        pending: null,
        version: 0,
        visibility,
      });
    }
  );

  test("someone who manages another person's survey isn't its owner", async () => {
    authorize(row({ ownerId: "user_2" }));

    const response = await getV3SurveyVisibility({
      authentication: session,
      instance,
      requestId,
      surveyId: SURVEY_ID,
    });

    expect((await readJson(response)).data).toMatchObject({ callerIsOwner: false });
  });

  test("reports no blockers for a settled restricted survey, whose only target is workspace", async () => {
    authorize(row({ visibility: "restricted" }));

    const response = await getV3SurveyVisibility({
      authentication: session,
      instance,
      requestId,
      surveyId: SURVEY_ID,
    });

    expect((await readJson(response)).data).toMatchObject({ allowedTargets: ["workspace"], blockers: [] });
    expect(findSurveyOutboundBlockers).not.toHaveBeenCalled();
  });

  test("403 for an API key, like the POST", async () => {
    const response = await getV3SurveyVisibility({
      authentication: apiKey,
      instance,
      requestId,
      surveyId: SURVEY_ID,
    });

    expect(response.status).toBe(403);
    expect(getAuthorizedV3Survey).not.toHaveBeenCalled();
  });
});
