import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  DatabaseError,
  ResourceNotFoundError,
  TooManyRequestsError,
  ValidationError,
} from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { V3CustomCssInvalidError, V3CustomCssPlanRequiredError } from "@/app/api/v3/lib/custom-css";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { recordSurveyListPredicateMismatch } from "@/lib/authorization/metrics";
import { filterReadableSurveyIds } from "@/lib/authorization/resource-list";
import { capturePostHogEvent } from "@/lib/posthog";
import { getSurveysWithCustomCssAndOwnerName } from "@/lib/survey/service";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  SurveyCreationVisibilityNotAllowedError,
  SurveyCreationVisibilityNotEnabledError,
} from "@/lib/survey/visibility/creation";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import { SurveyWriteAfterCommitError } from "@/lib/survey/write-transaction";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { previewCustomCss } from "@/modules/custom-css/lib/service";
import { SurveyLinkedCreativesError } from "@/modules/ee/creatives/lib/linked-creatives";
import { SurveyPurgingError } from "@/modules/survey/archive/lib/survey-purging-error";
import { archiveSurvey, deleteSurvey, restoreSurvey } from "@/modules/survey/lib/surveys";
import { getSurveyCount, getWorkspaceSurveyCount } from "@/modules/survey/list/lib/survey";
import { getSurveyListPage } from "@/modules/survey/list/lib/survey-page";
import { getAuthorizedV3Survey } from "../authorization";
import { V3SurveyCreatePermissionError, V3SurveyInputValidationError, createV3Survey } from "../create";
import { V3SurveyEmbeddedFieldsError } from "../embedded-fields";
import { resolveV3EmbeddedFieldLibraryKeys } from "../embedded-fields-library";
import { parseV3SurveysListQuery } from "../parse-v3-surveys-list-query";
import { patchV3Survey } from "../patch-entry";
import {
  V3SurveyBrandKitChangedError,
  V3SurveyStaleError,
  V3SurveyStoredDocumentError,
} from "../patch-write-outcomes";
import { prepareV3SurveyCreateInput, prepareV3SurveyPatchInput } from "../prepare";
import { V3SurveyReferenceValidationError } from "../reference-validation";
import { ZV3CreateSurveyBody } from "../schemas";
import {
  V3SurveyLanguageError,
  V3SurveyUnsupportedShapeError,
  serializeV3SurveyFullListItem,
  serializeV3SurveyListItem,
  serializeV3SurveyResource,
} from "../serializers";
import { V3SurveyTargetingChangedError, V3SurveyTargetingRateLimitedError } from "../targeting";
import { V3SurveyWritePermissionError } from "../write-permissions";
import {
  archiveV3Survey,
  createV3SurveyResponse,
  createV3SurveyResponseFromRawInput,
  deleteV3Survey,
  editV3SurveyBlocksResponse,
  getV3Survey,
  listV3Surveys,
  mapV3SurveyCreateError,
  mapV3SurveyPatchError,
  patchV3SurveyResponse,
  restoreV3Survey,
  setV3SurveyBlockOrderResponse,
  validateV3Survey,
  validateV3SurveyFromRawInput,
} from "./operations";

vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    })),
  },
}));

vi.mock("@/app/api/v3/lib/auth", () => ({
  // Plain, like the visibility context below: survives the suites' `vi.resetAllMocks()`.
  getV3AuthorizationActor: (authentication: { apiKeyId?: string; user?: { id: string } } | null) =>
    authentication?.user ? { type: "user", id: authentication.user.id } : { type: "apiKey", id: "api_key_1" },
  requireV3WorkspaceAccess: vi.fn(),
}));

vi.mock("@/lib/authorization/resource-list", () => ({ filterReadableSurveyIds: vi.fn() }));

// ENG-3641: the dry-run half of the custom CSS service; the save rules have their own suite.
vi.mock("@/modules/custom-css/lib/service", () => ({
  previewCustomCss: vi.fn(),
  resolveCustomCssWrite: vi.fn(),
  invalidateCustomCssCaches: vi.fn(),
}));
vi.mock("@/lib/authorization/metrics", () => ({ recordSurveyListPredicateMismatch: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));

vi.mock("@/lib/posthog", () => ({
  capturePostHogEvent: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    survey: {
      findUnique: vi.fn(),
    },
    response: {
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/app/api/v3/lib/audit", () => ({ queueV3AuditLog: vi.fn(), skipV3AuditLog: vi.fn() }));
vi.mock("@/modules/survey/lib/surveys", () => ({
  deleteSurvey: vi.fn(),
  archiveSurvey: vi.fn(),
  restoreSurvey: vi.fn(),
}));

vi.mock("@/modules/survey/list/lib/survey", () => ({
  getSurveyCount: vi.fn(),
  getWorkspaceSurveyCount: vi.fn(),
}));

vi.mock("@/modules/survey/list/lib/survey-page", () => ({
  getSurveyListPage: vi.fn(),
}));

vi.mock("@/lib/survey/service", () => ({
  getSurveysWithCustomCssAndOwnerName: vi.fn(),
}));

vi.mock("../authorization", () => ({
  getAuthorizedV3Survey: vi.fn(),
}));

vi.mock("../create", async () => {
  const actual = await vi.importActual<typeof import("../create")>("../create");
  return {
    ...actual,
    createV3Survey: vi.fn(),
  };
});

vi.mock("../parse-v3-surveys-list-query", () => ({
  parseV3SurveysListQuery: vi.fn(),
}));

// The precondition and the errors it maps are the real ones (`patch-write-outcomes.ts`): operations.ts
// branches on `instanceof`, and a no-op precondition would let a stale no-write call through unnoticed.
vi.mock("../patch-entry", () => ({ patchV3Survey: vi.fn() }));

// ENG-6930: library linking by key reads the database; its own suite covers it.
// A pass-through by default: `vi.resetAllMocks()` restores this implementation rather than clearing it.
vi.mock("../embedded-fields-library", () => ({
  resolveV3EmbeddedFieldLibraryKeys: vi.fn((_workspaceId: string, input: unknown) =>
    Promise.resolve({
      ok: true,
      input,
    })
  ),
}));

vi.mock("../prepare", () => ({
  prepareV3SurveyCreateInput: vi.fn(),
  prepareV3SurveyPatchInput: vi.fn(),
}));

// ENG-3282: what the visibility context resolves to in these tests (marker off, an API key). Plain
// functions rather than `vi.fn()`s, so the suites' `vi.resetAllMocks()` cannot clear them.
const { RESOURCE_VISIBILITY, VISIBILITY_CONTEXT, visibilityOverride } = vi.hoisted(() => {
  const context = {
    actorContext: { enforced: false, kind: "apiKey" },
    gates: { entitled: false, ready: false },
  } as const;
  return {
    RESOURCE_VISIBILITY: { ...context, ownerName: null } as const,
    VISIBILITY_CONTEXT: context,
    // A test that needs enforcement on sets this and clears it again.
    // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
    visibilityOverride: { context: null as unknown },
  };
});

vi.mock("../visibility-context", () => ({
  resolveV3SurveyResourceVisibility: () => Promise.resolve(RESOURCE_VISIBILITY),
  resolveV3SurveyVisibilityContext: () => Promise.resolve(visibilityOverride.context ?? VISIBILITY_CONTEXT),
}));

vi.mock("../serializers", async () => {
  const actual = await vi.importActual<typeof import("../serializers")>("../serializers");
  return {
    ...actual,
    serializeV3SurveyFullListItem: vi.fn(),
    serializeV3SurveyListItem: vi.fn(),
    serializeV3SurveyResource: vi.fn(),
  };
});

const workspaceId = "tz4a98xxat96iws9zmbrgj3a";
const validSurveyId = "tz4a98xxat96iws9zmbrgj4c";
const requestId = "req_123";
const instance = "/api/v3/surveys";
const authentication: TV3Authentication = {
  type: "apiKey",
  apiKeyId: "api_key_1",
  organizationId: "org_1",
  workspacePermissions: [],
  organizationAccess: { accessControl: { read: false, write: false } },
};
const sessionAuthentication = {
  user: { id: "user_1", email: "user@example.com", name: "User" },
  expires: "2026-05-01",
} as TV3Authentication;
const authResult = { workspaceId, organizationId: "org_1" };
const survey: Pick<
  TSurvey,
  "id" | "workspaceId" | "name" | "status" | "type" | "updatedAt" | "questions" | "archivedAt"
> = {
  id: "survey_1",
  workspaceId,
  name: "Customer Survey",
  status: "draft",
  type: "link",
  archivedAt: null,
  // Every stored survey carries one, and the precondition check reads it on both the write and the
  // no-write path, so a fixture without it hides a 409 behind a TypeError.
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  // A v3-editable survey has no legacy questions; serializeV3SurveyResource rejects one that does.
  questions: [],
};
const serializedSurvey = {
  id: "survey_1",
  name: "Customer Survey",
};
const updatedSurvey = {
  ...survey,
  name: "Updated Survey",
};
const serializedUpdatedSurvey = {
  id: "survey_1",
  name: "Updated Survey",
};
const createBody = {
  workspaceId,
  name: "Customer Survey",
  defaultLanguage: "en-US",
  blocks: [
    {
      id: "tz4a98xxat96iws9zmbrgj4b",
      name: "Main Block",
      elements: [
        {
          id: "feedback",
          type: "openText",
          headline: { "en-US": "What should we improve?" },
          required: true,
        },
      ],
    },
  ],
};
const parsedCreateBody = ZV3CreateSurveyBody.parse(createBody);

function mockListQuery(overrides: Record<string, unknown> = {}) {
  vi.mocked(parseV3SurveysListQuery, { partial: true, deep: true }).mockReturnValue({
    ok: true,
    workspaceId,
    limit: 20,
    cursor: null,
    sortBy: undefined,
    filterCriteria: {},
    visibilityFilter: {},
    includeTotalCount: true,
    view: "summary",
    ...overrides,
  });
}

describe("listV3Surveys", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockListQuery();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [survey],
      nextCursor: "cursor_next",
    });
    vi.mocked(getSurveyCount).mockResolvedValue(7);
    vi.mocked(getWorkspaceSurveyCount).mockResolvedValue(9);
    vi.mocked(serializeV3SurveyListItem, { partial: true, deep: true }).mockReturnValue(serializedSurvey);
  });

  test("returns a serialized paginated survey list", async () => {
    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(requireV3WorkspaceAccess)).toHaveBeenCalledWith(
      authentication,
      workspaceId,
      "read",
      requestId,
      instance
    );
    expect(vi.mocked(getSurveyListPage)).toHaveBeenCalledWith(workspaceId, {
      limit: 20,
      cursor: null,
      sortBy: undefined,
      filterCriteria: {},
      actorContext: VISIBILITY_CONTEXT.actorContext,
      visibilityFilter: {},
    });
    expect(await readJson(response)).toEqual({
      data: [serializedSurvey],
      meta: { limit: 20, nextCursor: "cursor_next", totalCount: 7, workspaceSurveyCount: 9 },
    });
  });

  test("applies the single-use and PIN filters to the page and its total alike", async () => {
    const filterCriteria = { type: ["app", "link"], singleUse: false, pinProtected: false };
    mockListQuery({ filterCriteria });

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(getSurveyListPage)).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({ filterCriteria })
    );
    expect(vi.mocked(getSurveyCount)).toHaveBeenCalledWith(
      workspaceId,
      filterCriteria,
      VISIBILITY_CONTEXT.actorContext,
      {}
    );
  });

  test("reports an empty workspace when it holds no survey at all", async () => {
    vi.mocked(getWorkspaceSurveyCount).mockResolvedValue(0);

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect((await readJson(response)).meta?.workspaceSurveyCount).toBe(0);
  });

  test("skips both counts when they are not requested", async () => {
    mockListQuery({ includeTotalCount: false });

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(getSurveyCount)).not.toHaveBeenCalled();
    expect(vi.mocked(getWorkspaceSurveyCount)).not.toHaveBeenCalled();
    const body = await readJson(response);
    expect(body.meta?.totalCount).toBeNull();
    expect(body.meta?.workspaceSurveyCount).toBeNull();
  });

  test("returns bad request for invalid query parameters", async () => {
    vi.mocked(parseV3SurveysListQuery, { partial: true, deep: true }).mockReturnValue({
      ok: false,
      invalid_params: [{ name: "workspaceId", reason: "Required" }],
    });

    const response = await listV3Surveys({
      searchParams: new URLSearchParams(),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect((await readJson(response)).invalid_params).toEqual([{ name: "workspaceId", reason: "Required" }]);
  });

  test("returns authorization responses from workspace access", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(problemForbidden(requestId, "nope", instance));

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(getSurveyListPage)).not.toHaveBeenCalled();
  });

  test("maps resource and database failures to v3 problem responses", async () => {
    vi.mocked(getSurveyListPage).mockRejectedValueOnce(new ResourceNotFoundError("Workspace", workspaceId));

    const forbidden = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });
    expect(forbidden.status).toBe(403);

    vi.mocked(getSurveyListPage).mockRejectedValueOnce(new DatabaseError("db down"));
    const internal = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });
    expect(internal.status).toBe(500);
  });
});

describe("listV3Surveys view=full (ENG-6861)", () => {
  const enforcedMember = {
    actorContext: { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "user_1" },
    gates: { entitled: true, ready: true },
  };
  const settled = { visibilityProjectedVersion: 1, visibilityVersion: 1 };
  const list = () =>
    listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId, view: "full" }),
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

  beforeEach(() => {
    vi.resetAllMocks();
    mockListQuery({ view: "full" });
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getSurveyCount).mockResolvedValue(3);
    vi.mocked(getWorkspaceSurveyCount).mockResolvedValue(3);
    vi.mocked(serializeV3SurveyFullListItem, { partial: true, deep: true }).mockImplementation(
      (row, document) => ({ id: row.id, documentName: document.survey.name })
    );
  });

  afterEach(() => {
    visibilityOverride.context = null;
  });

  test("reads the page's documents in one query and keeps the page order", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_b" }, { id: "survey_a" }],
      nextCursor: "cursor_next",
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_a", name: "A", questions: [] }, ownerName: null },
      { survey: { id: "survey_b", name: "B", questions: [] }, ownerName: null },
    ]);

    const response = await list();

    expect(response.status).toBe(200);
    expect(getSurveysWithCustomCssAndOwnerName).toHaveBeenCalledTimes(1);
    expect(getSurveysWithCustomCssAndOwnerName).toHaveBeenCalledWith(
      workspaceId,
      ["survey_b", "survey_a"],
      buildVisibleSurveyWhere(VISIBILITY_CONTEXT.actorContext as TSurveyActorContext)
    );
    expect(serializeV3SurveyListItem).not.toHaveBeenCalled();
    expect(await readJson(response)).toEqual({
      data: [
        { id: "survey_b", documentName: "B" },
        { id: "survey_a", documentName: "A" },
      ],
      meta: {
        limit: 20,
        nextCursor: "cursor_next",
        totalCount: 3,
        workspaceSurveyCount: 3,
        unsupportedSurveyIds: [],
      },
    });
  });

  test("reads documents only for the rows the graph confirmed", async () => {
    visibilityOverride.context = enforcedMember;
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [
        { id: "survey_ok", ...settled },
        { id: "survey_leak", ...settled },
      ],
      nextCursor: null,
    });
    vi.mocked(filterReadableSurveyIds).mockResolvedValue(new Set(["survey_ok"]));
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_ok", name: "OK" }, ownerName: null },
    ]);

    const response = await list();

    // The visibility clause is applied again to the document read, so a survey restricted since the
    // page was read is not served whole.
    expect(getSurveysWithCustomCssAndOwnerName).toHaveBeenCalledWith(
      workspaceId,
      ["survey_ok"],
      buildVisibleSurveyWhere(enforcedMember.actorContext as TSurveyActorContext)
    );
    expect((await readJson(response)).data).toEqual([{ id: "survey_ok", documentName: "OK" }]);
  });

  test("drops a survey deleted between the page and the document read", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_kept" }, { id: "survey_gone" }],
      nextCursor: null,
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_kept", name: "Kept" }, ownerName: null },
    ]);

    const body = await readJson(await list());

    expect(body.data).toEqual([{ id: "survey_kept", documentName: "Kept" }]);
    expect(body.meta?.unsupportedSurveyIds).toEqual([]);
  });

  test("reports a legacy question-based survey in meta instead of failing the page", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_legacy" }, { id: "survey_blocks" }],
      nextCursor: "cursor_next",
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_legacy", name: "Legacy" }, ownerName: null },
      { survey: { id: "survey_blocks", name: "Blocks" }, ownerName: null },
    ]);
    vi.mocked(serializeV3SurveyFullListItem, { partial: true, deep: true }).mockImplementation(
      (row, document) => {
        if (row.id === "survey_legacy") throw new V3SurveyUnsupportedShapeError("legacy");
        return { id: row.id, documentName: document.survey.name };
      }
    );

    const response = await list();

    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.data).toEqual([{ id: "survey_blocks", documentName: "Blocks" }]);
    expect(body.meta).toMatchObject({ nextCursor: "cursor_next", unsupportedSurveyIds: ["survey_legacy"] });
  });

  test("does not swallow other serialization failures", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_1" }],
      nextCursor: null,
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName, { partial: true, deep: true }).mockResolvedValue([
      { survey: { id: "survey_1", name: "One" }, ownerName: null },
    ]);
    vi.mocked(serializeV3SurveyFullListItem).mockImplementation(() => {
      throw new Error("boom");
    });

    expect((await list()).status).toBe(500);
  });

  test("an empty page answers an empty full page", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [],
      nextCursor: null,
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName).mockResolvedValue([]);

    const body = await readJson(await list());

    expect(body.data).toEqual([]);
    expect(body.meta?.unsupportedSurveyIds).toEqual([]);
  });

  test("draws a full page from its own rate limit as well", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [],
      nextCursor: null,
    });
    vi.mocked(getSurveysWithCustomCssAndOwnerName).mockResolvedValue([]);

    expect((await list()).status).toBe(200);
    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3SurveysFullList, "user_1");

    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));
    const limited = await list();

    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("30");
    expect(getSurveyListPage).toHaveBeenCalledTimes(1);
  });

  test("the summary view reads no documents and adds nothing to meta", async () => {
    mockListQuery({ view: "summary" });
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_1" }],
      nextCursor: null,
    });
    vi.mocked(serializeV3SurveyListItem).mockImplementation(
      (row) => ({ id: row.id }) as ReturnType<typeof serializeV3SurveyListItem>
    );

    const body = await readJson(await list());

    expect(getSurveysWithCustomCssAndOwnerName).not.toHaveBeenCalled();
    expect(applyRateLimit).not.toHaveBeenCalledWith(
      rateLimitConfigs.api.v3SurveysFullList,
      expect.anything()
    );
    expect(body.meta).not.toHaveProperty("unsupportedSurveyIds");
  });
});

describe("createV3SurveyResponse", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(createV3Survey, { partial: true }).mockResolvedValue(survey);
    vi.mocked(serializeV3SurveyResource, { partial: true }).mockReturnValue(serializedSurvey);
  });

  test("creates a survey, serializes it, and enriches the audit log", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe("/api/v3/surveys/survey_1");
    // Negative control for the level, not just the check: validateV3Survey was moved across this
    // same seam from "readWrite" to "read" because it writes nothing. Create does write, so it must
    // stay at "readWrite" — without this, the same move here would pass the suite.
    expect(vi.mocked(requireV3WorkspaceAccess)).toHaveBeenCalledWith(
      authentication,
      workspaceId,
      "readWrite",
      requestId,
      instance
    );
    expect(vi.mocked(createV3Survey)).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        name: "Customer Survey",
        type: "link",
        status: "draft",
        defaultLanguage: "en-US",
        metadata: {},
        blocks: [
          expect.objectContaining({
            elements: [
              expect.objectContaining({
                headline: { default: "What should we improve?" },
              }),
            ],
          }),
        ],
      }),
      authentication,
      requestId,
      "org_1",
      { report: {} }
    );
    expect(capturePostHogEvent).not.toHaveBeenCalled();
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
      newObject: serializedSurvey,
    });
    expect(await readJson(response)).toEqual({ data: serializedSurvey });
  });

  // ENG-7508: the create-only visibility reaches the operation through the raw HTTP body path, where
  // the v3 request schema is what admits it and nothing else strips it.
  test("forwards a create body's visibility from the raw-input path", async () => {
    await createV3SurveyResponseFromRawInput({
      body: { ...createBody, visibility: "workspace" },
      authentication,
      requestId,
      instance,
    });

    expect(vi.mocked(createV3Survey)).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, visibility: "workspace" }),
      authentication,
      requestId,
      "org_1",
      { report: {} }
    );
  });

  test("answers 201 for a survey that committed when only the work after its commit failed", async () => {
    vi.mocked(createV3Survey).mockRejectedValue(
      new SurveyWriteAfterCommitError(survey, new Error("response alert subscription failed"))
    );
    const auditLog = {} as TV3AuditLog;

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
      auditLog,
    });

    // The survey exists: a 500 here would have the client create a second one on retry.
    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe("/api/v3/surveys/survey_1");
    expect(auditLog).toMatchObject({ targetId: "survey_1" });
  });

  test("still answers a create that failed before committing with its error", async () => {
    vi.mocked(createV3Survey).mockRejectedValue(new V3SurveyInputValidationError([]));

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
  });

  // ENG-7508: a create-only visibility that cannot be honoured. Both refusals happen before any write,
  // and each keeps the code the visibility endpoints use so one client branch covers both paths.
  test("answers a create asking for restricted where the feature is off with 403 visibility_not_enabled", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(new SurveyCreationVisibilityNotEnabledError());

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({
      status: 403,
      code: "visibility_not_enabled",
      detail: "Survey visibility is not enabled for this organization",
    });
  });

  test("answers an ownerless create asking for restricted with 422 visibility_change_not_allowed", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(new SurveyCreationVisibilityNotAllowedError());

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
    const body = await readJson(response);
    expect(body).toMatchObject({ status: 422, code: "visibility_change_not_allowed" });
    expect(body.detail).toContain('visibility "workspace"');
    // The change endpoint's detail tells the caller to duplicate the survey; a create has none to
    // duplicate, so that wording must not leak here.
    expect(body.detail).not.toContain("Duplicate it");
  });

  test.each(["template", "import"] as const)(
    "captures survey_created with created_from %s",
    async (createdFrom) => {
      const response = await createV3SurveyResponse({
        body: parsedCreateBody,
        authentication: sessionAuthentication,
        requestId,
        instance,
        createdFrom,
      });

      expect(response.status).toBe(201);
      expect(capturePostHogEvent).toHaveBeenCalledWith(
        "user_1",
        "survey_created",
        {
          survey_id: "survey_1",
          survey_type: "link",
          organization_id: "org_1",
          workspace_id: workspaceId,
          // 0, not 1: a v3 survey has blocks, never legacy questions. The old fixture carried a
          // legacy shape, which is why this used to read 1. See review-followups.md — the
          // question_count property itself is always 0 for v3 creates.
          question_count: 0,
          created_from: createdFrom,
        },
        { organizationId: "org_1", workspaceId }
      );
    }
  );

  test("returns authorization responses from workspace access", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(problemForbidden(requestId, "nope", instance));

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(createV3Survey)).not.toHaveBeenCalled();
  });

  test("returns bad requests for invalid raw create input", async () => {
    const response = await createV3SurveyResponseFromRawInput({
      body: { workspaceId, name: "Customer Survey", blocks: [] },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect(vi.mocked(requireV3WorkspaceAccess)).not.toHaveBeenCalled();
    expect(vi.mocked(createV3Survey)).not.toHaveBeenCalled();
    expect(await readJson(response)).toMatchObject({
      invalid_params: [
        expect.objectContaining({
          name: "blocks",
        }),
      ],
    });
  });

  test("maps validation, shape, permission, missing resource, and database errors", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(
      new V3SurveyReferenceValidationError([{ name: "blocks.0", reason: "Unknown element" }])
    );
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(422);

    vi.mocked(createV3Survey).mockRejectedValueOnce(new V3SurveyUnsupportedShapeError("Unsupported"));
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(400);

    vi.mocked(createV3Survey).mockRejectedValueOnce(new V3SurveyCreatePermissionError("No external URLs"));
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(createV3Survey).mockRejectedValueOnce(new ResourceNotFoundError("Workspace", workspaceId));
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(createV3Survey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(500);
  });

  test("answers a spent custom CSS budget on create with 429 and its Retry-After", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
  });

  // ENG-2587. The document passes `ZV3CreateSurveyBody` but fails the survey service's stricter
  // write schema; `executeV3SurveyCreate` catches that with a pre-write parse and throws this typed
  // error. Before the fix there was no branch for it and it landed on the generic 500.
  test("answers an Embedded Data refusal with 400 naming the path (ENG-6930)", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(
      new V3SurveyEmbeddedFieldsError([{ name: "embeddedFields.0.key", reason: "No such library field" }])
    );

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([
      { name: "embeddedFields.0.key", reason: "No such library field" },
    ]);
  });

  test("maps V3SurveyInputValidationError to 422 naming the offending path", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(
      new V3SurveyInputValidationError([{ name: "blocks.0.elements.0.buttonUrl", reason: "Invalid url" }])
    );

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
    expect(await readJson(response)).toMatchObject({
      invalid_params: [expect.objectContaining({ name: "blocks.0.elements.0.buttonUrl" })],
    });
  });

  // The reason the branch above is keyed on the typed error and not on `ValidationError`:
  // `createSurvey` also throws `ValidationError` from work that runs *after* its transaction
  // commits (`subscribeOrganizationMembersToSurveyResponses` -> `updateUser` re-validates the
  // user's stored `notificationSettings` JSON). The survey row exists by then, so answering 4xx
  // would tell the caller nothing was written and invite a duplicate retry — and it would drop a
  // genuine server fault out of 5xx alerting. Those must keep the 500.
  test("keeps a bare ValidationError on the 500 path, so post-commit faults are not reported as 4xx", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(
      new ValidationError("Validation failed: notificationSettings.alertExpected boolean")
    );

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(500);
  });
});

describe("getV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockReturnValue(serializedSurvey);
  });

  test("returns a serialized survey resource with language selection", async () => {
    const response = await getV3Survey({
      surveyId: "survey_1",
      lang: ["en-US"],
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith({
      surveyId: "survey_1",
      authentication,
      access: "read",
      requestId,
      instance,
    });
    expect(vi.mocked(serializeV3SurveyResource)).toHaveBeenCalledWith(survey, RESOURCE_VISIBILITY, {
      lang: ["en-US"],
    });
    expect(await readJson(response)).toEqual({ data: serializedSurvey });
  });

  test("returns authorization responses from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await getV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
  });

  test("maps serializer language and shape errors to bad requests", async () => {
    vi.mocked(serializeV3SurveyResource).mockImplementationOnce(() => {
      throw new V3SurveyLanguageError("Unknown language", "xx-YY");
    });
    const languageResponse = await getV3Survey({
      surveyId: "survey_1",
      lang: ["xx-YY"],
      authentication,
      requestId,
      instance,
    });
    expect(languageResponse.status).toBe(400);
    expect((await readJson(languageResponse)).invalid_params?.[0]).toMatchObject({
      name: "lang",
      identifier: "xx-YY",
    });

    vi.mocked(serializeV3SurveyResource).mockImplementationOnce(() => {
      throw new V3SurveyUnsupportedShapeError("Unsupported shape");
    });
    const shapeResponse = await getV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
    });
    expect(shapeResponse.status).toBe(400);
  });

  test("maps database errors from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey).mockRejectedValue(new DatabaseError("db down"));

    const response = await getV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(500);
  });
});

describe("MCP confirmation on surveys with responses (ENG-6930)", () => {
  const liveSurvey = { ...survey, status: "inProgress" as const };
  const base = { surveyId: "survey_1", authentication, requestId, instance };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: liveSurvey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(prisma.response.findFirst, { partial: true, deep: true }).mockResolvedValue({
      id: "response_1",
    });
    vi.mocked(patchV3Survey, { partial: true, deep: true }).mockResolvedValue(updatedSurvey);
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockReturnValue(serializedSurvey);
    vi.mocked(deleteSurvey, { partial: true, deep: true }).mockResolvedValue(liveSurvey);
  });

  test("refuses a change to a live survey with responses until the call confirms, with the editor's caution", async () => {
    const response = await patchV3SurveyResponse({
      ...base,
      body: { name: "Renamed" },
      writeConfirmation: { confirmed: false },
    });

    expect(response.status).toBe(428);
    const body = await response.json();
    expect(body.detail).toBe(
      "This survey has responses. Changes may lead to inconsistencies. This may cause data inconsistencies in the survey summary. We recommend duplicating the survey instead. Pass confirm: true after the user agrees."
    );
    expect(patchV3Survey).not.toHaveBeenCalled();
    expect(prisma.response.findFirst).toHaveBeenCalledWith({
      where: { surveyId: "survey_1" },
      select: { id: true },
    });
  });

  test("lets the change through once the call confirms", async () => {
    const response = await patchV3SurveyResponse({
      ...base,
      body: { name: "Renamed" },
      writeConfirmation: { confirmed: true },
    });

    expect(response.status).toBe(200);
    expect(patchV3Survey).toHaveBeenCalled();
  });

  test("covers the block tools too", async () => {
    const edit = await editV3SurveyBlocksResponse({
      ...base,
      body: { ops: [{ op: "remove", id: "blk_a" }] },
      writeConfirmation: { confirmed: false },
    });
    const reorder = await setV3SurveyBlockOrderResponse({
      ...base,
      body: { order: ["blk_a"] },
      writeConfirmation: { confirmed: false },
    });

    expect([edit.status, reorder.status]).toEqual([428, 428]);
    expect(patchV3Survey).not.toHaveBeenCalled();
  });

  test("refuses deleting a survey with responses with the delete warning", async () => {
    const response = await deleteV3Survey({ ...base, writeConfirmation: { confirmed: false } });

    expect(response.status).toBe(428);
    expect((await response.json()).detail).toBe(
      "This survey has responses. Are you sure you want to delete this survey and all of its responses? Pass confirm: true after the user agrees."
    );
    expect(deleteSurvey).not.toHaveBeenCalled();

    expect((await deleteV3Survey({ ...base, writeConfirmation: { confirmed: true } })).status).toBe(204);
  });

  test("needs nothing on a survey without responses", async () => {
    vi.mocked(prisma.response.findFirst).mockResolvedValue(null);

    const response = await patchV3SurveyResponse({
      ...base,
      body: { name: "Renamed" },
      writeConfirmation: { confirmed: false },
    });

    expect(response.status).toBe(200);
  });

  test("needs nothing on a draft, which is not even checked for responses", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });

    const response = await patchV3SurveyResponse({
      ...base,
      body: { name: "Renamed" },
      writeConfirmation: { confirmed: false },
    });

    expect(response.status).toBe(200);
    expect(prisma.response.findFirst).not.toHaveBeenCalled();
  });

  test("leaves the v3 HTTP API unchanged: no option, no check", async () => {
    const response = await patchV3SurveyResponse({ ...base, body: { name: "Renamed" } });

    expect(response.status).toBe(200);
    expect(prisma.response.findFirst).not.toHaveBeenCalled();
  });
});

describe("deleteV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(deleteSurvey, { partial: true, deep: true }).mockResolvedValue(survey);
  });

  test("deletes an authorized survey and enriches the audit log", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await deleteV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(204);
    expect(vi.mocked(deleteSurvey)).toHaveBeenCalledWith("survey_1", {
      onCreativesUnlinked: expect.any(Function),
    });
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
      oldObject: survey,
    });
  });

  test("409 survey_has_linked_creatives naming the creatives that still open the survey", async () => {
    const creatives = [{ id: "clcr1234567890123456789012", name: "Feedback tab" }];
    vi.mocked(deleteSurvey).mockRejectedValueOnce(new SurveyLinkedCreativesError("delete", creatives));

    const response = await deleteV3Survey({ surveyId: "survey_1", authentication, requestId, instance });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "survey_has_linked_creatives",
      detail: "Delete the creatives that open or show this survey before deleting it",
      details: { creatives },
      requestId,
    });
  });

  test("audits each archived creative the delete unlinked as an update by the same caller", async () => {
    const auditLog = {
      userId: "user_1",
      userType: "user",
      apiUrl: instance,
      eventId: "evt",
    } as unknown as TV3AuditLog;

    await deleteV3Survey({ surveyId: "survey_1", authentication, requestId, instance, auditLog });
    const [[, options]] = vi.mocked(deleteSurvey).mock.calls;
    await options?.onCreativesUnlinked?.([{ id: "cr_1", name: "Old tab" }], { organizationId: "org_1" });

    expect(queueV3AuditLog).toHaveBeenCalledWith(
      {
        userId: "user_1",
        userType: "user",
        apiUrl: instance,
        organizationId: "org_1",
        action: "updated",
        targetType: "creative",
        targetId: "cr_1",
        status: "success",
        oldObject: { surveyId: "survey_1" },
        newObject: { surveyId: null },
      },
      requestId,
      expect.anything()
    );
  });

  test("returns authorization responses from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await deleteV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(deleteSurvey)).not.toHaveBeenCalled();
  });

  test("maps missing resource and database delete failures", async () => {
    vi.mocked(deleteSurvey).mockRejectedValueOnce(new ResourceNotFoundError("Survey", "survey_1"));
    expect(
      (
        await deleteV3Survey({
          surveyId: "survey_1",
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(deleteSurvey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (
        await deleteV3Survey({
          surveyId: "survey_1",
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(500);
  });
});

describe("patchV3SurveyResponse", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // The fixture is live (`archivedAt: null`), so the read-only guard lets patches through.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(patchV3Survey, { partial: true, deep: true }).mockResolvedValue(updatedSurvey);
    vi.mocked(serializeV3SurveyResource).mockImplementation((input) => {
      return input.name === "Updated Survey"
        ? (serializedUpdatedSurvey as ReturnType<typeof serializeV3SurveyResource>)
        : (serializedSurvey as ReturnType<typeof serializeV3SurveyResource>);
    });
  });

  test("reports a stored survey that fails the v3 contract as a state error, not a client error", async () => {
    // ENG-3070: the caller sent { name }, so invalid_params naming blocks.* is about the stored
    // survey. A distinct code says so rather than looking like a malformed request.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyStoredDocumentError([
        { name: "blocks.0.elements.0.headline", reason: "missing translation" },
      ])
    );

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { name: "Renamed" },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(body.detail).toMatch(/into the stored survey/);
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "blocks.0.elements.0.headline" })]);
  });

  test("answers formats that disagree with 400 naming the path (ENG-6930)", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyEmbeddedFieldsError([{ name: "variables.0.name", reason: "Variable name differs" }])
    );

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { embeddedFields: [], variables: [] },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([
      { name: "variables.0.name", reason: "Variable name differs" },
    ]);
  });

  test("patches an authorized survey, serializes it, and enriches the audit log", async () => {
    const auditLog = {} as TV3AuditLog;
    const patchBody = { name: "Updated Survey" };

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: patchBody,
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith({
      surveyId: "survey_1",
      authentication,
      access: "readWrite",
      requestId,
      instance,
    });
    // No `updatedAt` in the body → no precondition, last-write-wins as documented.
    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(survey, patchBody, {
      requestId,
      organizationId: "org_1",
      precondition: undefined,
      reportedVisibility: serializedSurvey,
      // ENG-3282: the caller's visible-survey clause, for targeting references.
      visibleSurveyWhere: expect.any(Object),
      targetingActor: expect.any(Object),
      // ENG-3641: the write report the custom CSS warnings come back through.
      report: {},
      // The custom CSS budget's principal: this fixture's authentication names no user or key.
      customCssPrincipal: "api_key_1",
      actor: { type: "apiKey", id: "api_key_1" },
    });
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
      oldObject: serializedSurvey,
      newObject: serializedUpdatedSurvey,
    });
    expect(await readJson(response)).toEqual({ data: serializedUpdatedSurvey });
  });

  test("returns authorization responses from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { name: "Updated Survey" },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("evaluates a round-tripped updatedAt before the body is validated", async () => {
    // A stale echo must answer 409 re-read-and-retry, not a 422 blaming the request for blocks that no
    // longer fit a survey that moved on. So the pipeline reads it off the body itself, ahead of prepare.
    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { name: "Stale", updatedAt: "2020-01-01T00:00:00.000Z" },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(409);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("forwards a matching round-tripped updatedAt as the write precondition", async () => {
    const body = { name: "Fresh", updatedAt: "2026-01-01T00:00:00.000Z" };

    await patchV3SurveyResponse({ surveyId: "survey_1", body, authentication, requestId, instance });

    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(survey, body, {
      requestId,
      organizationId: "org_1",
      precondition: { expectedUpdatedAt: new Date("2026-01-01T00:00:00.000Z") },
      reportedVisibility: expect.anything(),
      // ENG-3282: the caller's visible-survey clause, for targeting references.
      visibleSurveyWhere: expect.any(Object),
      targetingActor: expect.any(Object),
      // ENG-3641: the write report the custom CSS warnings come back through.
      report: {},
      // The custom CSS budget's principal: this fixture's authentication names no user or key.
      customCssPrincipal: "api_key_1",
      actor: { type: "apiKey", id: "api_key_1" },
    });
  });

  test("charges custom CSS processing to the caller and answers a spent budget with 429", async () => {
    // The patch decides whether it processes CSS; the operation only names who pays for it — the same
    // user or key CSS validation charges, so REST, MCP and the editor share one budget.
    vi.mocked(patchV3Survey).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { customCss: { light: "a{}", dark: null } },
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

    expect(vi.mocked(patchV3Survey).mock.lastCall?.[2]?.customCssPrincipal).toBe("user_1");
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
  });

  test("rejects patches to an archived survey with 422 and does not patch", async () => {
    // archivedAt is read from the survey already loaded by getAuthorizedV3Survey — no extra query.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, archivedAt: new Date() },
      authResult,
      response: null,
    });

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { status: "inProgress" },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("maps validation, shape, permission, missing resource, and database errors", async () => {
    vi.mocked(patchV3Survey).mockRejectedValueOnce(
      new V3SurveyReferenceValidationError([{ name: "blocks.0", reason: "Unknown element" }])
    );
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(422);

    vi.mocked(patchV3Survey).mockRejectedValueOnce(new V3SurveyUnsupportedShapeError("Unsupported"));
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(400);

    vi.mocked(patchV3Survey).mockRejectedValueOnce(new V3SurveyWritePermissionError("No external URLs"));
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(patchV3Survey).mockRejectedValueOnce(new ResourceNotFoundError("Survey", "survey_1"));
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(patchV3Survey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(500);
  });
});

describe("archiveV3Survey", () => {
  const archivePrevious = { id: "survey_1", status: "draft" as const, archivedAt: null };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(archiveSurvey, { partial: true, deep: true }).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: new Date(),
      changed: true,
      previous: archivePrevious,
    });
  });

  test("archives an authorized survey and enriches the audit log from the locked row", async () => {
    // The pre-read disagrees with what the service read under the lock; the audit must follow the service.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, status: "inProgress" },
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    const auditLog = {} as TV3AuditLog;

    const response = await archiveV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith({
      surveyId: "survey_1",
      authentication,
      access: "readWrite",
      requestId,
      instance,
    });
    expect(vi.mocked(archiveSurvey)).toHaveBeenCalledWith("survey_1");
    expect(skipV3AuditLog).not.toHaveBeenCalled();
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
    });
    // Exact, so reverting either object to the pre-read fails (it carries `inProgress`).
    expect(auditLog.oldObject).toEqual(archivePrevious);
    expect(auditLog.newObject).toEqual({ id: "survey_1", status: "paused", archivedAt: expect.any(Date) });
    // Archive is not a restore: an unconditional spread must not add the key (even as undefined).
    expect(auditLog.newObject).not.toHaveProperty("retentionExemptionId");
  });

  test("skips an archive the service wrote nothing for, even when the pre-read saw it live", async () => {
    const auditLog = {} as TV3AuditLog;
    const archivedAt = new Date("2026-01-01T00:00:00.000Z");
    vi.mocked(archiveSurvey).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt,
      changed: false,
      previous: { id: "survey_1", status: "paused", archivedAt },
    });

    const response = await archiveV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(skipV3AuditLog).toHaveBeenCalledWith(auditLog);
    expect(auditLog.oldObject).toEqual({ id: "survey_1", status: "paused", archivedAt });
  });

  test("audits an archive that wrote even though the pre-read saw it archived", async () => {
    const auditLog = {} as TV3AuditLog;
    const archivedAt = new Date("2026-01-01T00:00:00.000Z");
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, archivedAt },
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });

    const response = await archiveV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(skipV3AuditLog).not.toHaveBeenCalled();
  });

  test("returns authorization responses from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await archiveV3Survey({ surveyId: "survey_1", authentication, requestId, instance });

    expect(response.status).toBe(403);
    expect(vi.mocked(archiveSurvey)).not.toHaveBeenCalled();
  });

  test("maps missing resource and database failures", async () => {
    vi.mocked(archiveSurvey).mockRejectedValueOnce(new ResourceNotFoundError("Survey", "survey_1"));
    expect(
      (await archiveV3Survey({ surveyId: "survey_1", authentication, requestId, instance })).status
    ).toBe(403);

    vi.mocked(archiveSurvey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (await archiveV3Survey({ surveyId: "survey_1", authentication, requestId, instance })).status
    ).toBe(500);
  });
});

describe("restoreV3Survey", () => {
  const archivedSurvey = { ...survey, archivedAt: new Date("2026-01-01T00:00:00.000Z") };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: archivedSurvey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(restoreSurvey, { partial: true, deep: true }).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: null,
      changed: true,
      previous: { id: "survey_1", status: "draft", archivedAt: archivedSurvey.archivedAt },
    });
  });

  test("restores an authorized survey and enriches the audit log from the locked row", async () => {
    // The pre-read disagrees with the service's locked row; the audit must follow the service.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...archivedSurvey, status: "inProgress" },
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    const auditLog = {} as TV3AuditLog;

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    // An API key has no user to record on a retention exemption the restore makes.
    expect(vi.mocked(restoreSurvey)).toHaveBeenCalledWith("survey_1", { restoredById: null });
    // No exemption made, no exemption event.
    expect(vi.mocked(queueV3AuditLog)).not.toHaveBeenCalled();
    expect(skipV3AuditLog).not.toHaveBeenCalled();
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
    });
    // Exact, so reverting either object to the pre-read fails (it carries `inProgress`).
    expect(auditLog.oldObject).toEqual({
      id: "survey_1",
      status: "draft",
      archivedAt: archivedSurvey.archivedAt,
    });
    expect(auditLog.newObject).toEqual({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: null,
    });
    expect(auditLog.newObject).toHaveProperty("retentionExemptionId", null);
  });

  test("audits a restore that wrote even though the pre-read saw it live", async () => {
    // The pre-read is live; a concurrent archive landed before the service's lock, so it really restores.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    const auditLog = {} as TV3AuditLog;
    const archivedAt = new Date("2026-01-01T00:00:00.000Z");
    vi.mocked(restoreSurvey).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: null,
      changed: true,
      previous: { id: "survey_1", status: "draft", archivedAt },
    });

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(skipV3AuditLog).not.toHaveBeenCalled();
    // A concurrent archive of the pre-read draft sets archivedAt but leaves status `draft`.
    expect(auditLog.oldObject).toEqual({ id: "survey_1", status: "draft", archivedAt });
  });

  test("keeps a no-op restore out of the audit trail", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(restoreSurvey).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: null,
      changed: false,
      previous: { id: "survey_1", status: "draft", archivedAt: null },
    });
    const auditLog = {} as TV3AuditLog;

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(skipV3AuditLog).toHaveBeenCalledWith(auditLog);
    expect(auditLog.oldObject).toEqual({ id: "survey_1", status: "draft", archivedAt: null });
  });

  test("records the signed-in user as the restorer, and the retention exemption in the audit log", async () => {
    vi.mocked(restoreSurvey).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: "exemption_1",
      changed: true,
      previous: { id: "survey_1", status: "draft", archivedAt: archivedSurvey.archivedAt },
    });
    const auditLog: TV3AuditLog = {} as TV3AuditLog;

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication: { user: { id: "user_1" } } as unknown as TV3Authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(restoreSurvey)).toHaveBeenCalledWith("survey_1", { restoredById: "user_1" });
    expect(auditLog.newObject).toMatchObject({ retentionExemptionId: "exemption_1" });
    // The exemption gets its own event, like one made through the exemptions API.
    expect(vi.mocked(queueV3AuditLog)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        targetType: "retentionExemption",
        targetId: "exemption_1",
        organizationId: "org_1",
        status: "success",
        newObject: { surveyId: "survey_1", policy: "surveys", source: "restore" },
      }),
      requestId,
      expect.anything()
    );
    // The lifecycle ack stays the minimal shape.
    expect((await response.json()).data).toEqual({ id: "survey_1", status: "paused", archivedAt: null });
  });

  test("refuses a survey that is being purged with a 403 that says why", async () => {
    vi.mocked(restoreSurvey).mockRejectedValueOnce(new SurveyPurgingError());
    const auditLog = {} as TV3AuditLog;

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.code).toBe("forbidden");
    expect(body.detail).toBe("This survey is being permanently deleted and can't be restored.");
    expect(auditLog.newObject).toBeUndefined();
  });

  test("maps missing resource and database failures", async () => {
    vi.mocked(restoreSurvey).mockRejectedValueOnce(new ResourceNotFoundError("Survey", "survey_1"));
    expect(
      (await restoreV3Survey({ surveyId: "survey_1", authentication, requestId, instance })).status
    ).toBe(403);

    vi.mocked(restoreSurvey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (await restoreV3Survey({ surveyId: "survey_1", authentication, requestId, instance })).status
    ).toBe(500);
  });
});

describe("validateV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(prepareV3SurveyCreateInput, { partial: true, deep: true }).mockReturnValue({
      ok: true,
      document: parsedCreateBody,
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
    });
    vi.mocked(prepareV3SurveyPatchInput, { partial: true, deep: true }).mockReturnValue({
      ok: false,
      validation: { invalidParams: [{ name: "name", reason: "Required" }] },
    });
  });

  test("reports an unknown library key as invalid, without preparing the payload (ENG-6930)", async () => {
    vi.mocked(resolveV3EmbeddedFieldLibraryKeys).mockResolvedValue({
      ok: false,
      invalidParams: [{ name: "embeddedFields.0.key", reason: "No such library field" }],
    });

    const patchResponse = await validateV3Survey({
      body: { operation: "patch", surveyId: validSurveyId, data: { embeddedFields: [{ key: "x" }] } },
      authentication,
      requestId,
      instance,
    });
    const createResponse = await validateV3Survey({
      body: { operation: "create", data: { ...createBody, embeddedFields: [{ key: "x" }] } },
      authentication,
      requestId,
      instance,
    });

    for (const response of [patchResponse, createResponse]) {
      expect(response.status).toBe(200);
      expect((await readJson(response)).data).toMatchObject({
        valid: false,
        invalid_params: [{ name: "embeddedFields.0.key", reason: "No such library field" }],
      });
    }
    // Scoped to the workspace the caller was authorized for, and to the survey's own links.
    expect(resolveV3EmbeddedFieldLibraryKeys).toHaveBeenCalledWith(
      survey.workspaceId,
      { embeddedFields: [{ key: "x" }] },
      undefined // the fixture links no fields
    );
    expect(resolveV3EmbeddedFieldLibraryKeys).toHaveBeenCalledWith(workspaceId, expect.anything());
    expect(prepareV3SurveyPatchInput).not.toHaveBeenCalled();
    expect(prepareV3SurveyCreateInput).not.toHaveBeenCalled();
  });

  test("validates create input and checks workspace access when workspaceId is present", async () => {
    const response = await validateV3Survey({
      body: { operation: "create", data: createBody },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    // "read", not "readWrite": validation writes nothing, and the MCP validate_survey tool is
    // registered surveys:read. Raising this back to readWrite re-breaks that tool (ENG-2179).
    expect(vi.mocked(requireV3WorkspaceAccess)).toHaveBeenCalledWith(
      authentication,
      workspaceId,
      "read",
      requestId,
      instance
    );
    expect(await readJson(response)).toEqual({
      data: {
        valid: true,
        operation: "create",
        invalid_params: [],
        languages: [{ code: "en-US", default: true, enabled: true, writeBehavior: "connect_or_create" }],
      },
    });
  });

  test("returns authorization responses while validating create input", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(problemForbidden(requestId, "nope", instance));

    const response = await validateV3Survey({
      body: { operation: "create", data: createBody },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(prepareV3SurveyCreateInput)).not.toHaveBeenCalled();
  });

  // ENG-7508: the dry run stopped at the v3 document checks while the create also runs the survey
  // service's write schema, so these documents came back valid here and then 422 from the create.
  test("fails a create document the create's write schema refuses, naming what create names", async () => {
    const actualPrepare = await vi.importActual<typeof import("../prepare")>("../prepare");
    vi.mocked(prepareV3SurveyCreateInput).mockImplementation(actualPrepare.prepareV3SurveyCreateInput);

    const response = await validateV3Survey({
      body: {
        operation: "create",
        data: {
          ...createBody,
          blocks: [
            {
              ...createBody.blocks[0],
              elements: [
                {
                  id: "duplicate_choices",
                  type: "multipleChoiceSingle",
                  headline: { "en-US": "Pick one" },
                  required: false,
                  choices: [
                    { id: "c1", label: { "en-US": "Same" } },
                    { id: "c2", label: { "en-US": "Same" } },
                  ],
                },
              ],
            },
          ],
        },
      },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toEqual({
      valid: false,
      operation: "create",
      // No `code`: the write schema reports it through the refinement, as create's 422 does.
      invalid_params: [
        {
          name: "blocks.0.elements.0.choices",
          reason: "Element 1 in block 1 has duplicate choice labels for the following languages:",
        },
      ],
    });
  });

  // ENG-2586: validate and create accept the same supported schemes and refuse the same malformed
  // CTA button URLs, with the document check naming the field the same way.
  test.each([
    "https://example.com",
    "http://example.com/docs",
    "mailto:support@example.com",
    "tel:+123456789",
  ])("reports a create document with the formatted CTA buttonUrl %s valid", async (buttonUrl) => {
    const actualPrepare = await vi.importActual<typeof import("../prepare")>("../prepare");
    vi.mocked(prepareV3SurveyCreateInput).mockImplementation(actualPrepare.prepareV3SurveyCreateInput);

    const response = await validateV3Survey({
      body: {
        operation: "create",
        data: {
          ...createBody,
          blocks: [
            {
              ...createBody.blocks[0],
              elements: [
                {
                  id: "cta",
                  type: "cta",
                  headline: { "en-US": "Continue" },
                  required: false,
                  buttonExternal: true,
                  buttonUrl,
                  ctaButtonLabel: { "en-US": "Open" },
                },
              ],
            },
          ],
        },
      },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toMatchObject({
      valid: true,
      operation: "create",
      invalid_params: [],
    });
  });

  test("reports a malformed CTA buttonUrl in create validation", async () => {
    const actualPrepare = await vi.importActual<typeof import("../prepare")>("../prepare");
    vi.mocked(prepareV3SurveyCreateInput).mockImplementation(actualPrepare.prepareV3SurveyCreateInput);

    const response = await validateV3Survey({
      body: {
        operation: "create",
        data: {
          ...createBody,
          blocks: [
            {
              ...createBody.blocks[0],
              elements: [
                {
                  id: "cta",
                  type: "cta",
                  headline: { "en-US": "Continue" },
                  required: false,
                  buttonExternal: true,
                  buttonUrl: "tel:call-us",
                  ctaButtonLabel: { "en-US": "Open" },
                },
              ],
            },
          ],
        },
      },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toEqual({
      valid: false,
      operation: "create",
      invalid_params: [
        {
          name: "blocks.0.elements.0.buttonUrl",
          reason: "tel: link must include a valid phone number",
        },
      ],
    });
  });

  test("still reports a create document the create accepts as valid", async () => {
    const actualPrepare = await vi.importActual<typeof import("../prepare")>("../prepare");
    vi.mocked(prepareV3SurveyCreateInput).mockImplementation(actualPrepare.prepareV3SurveyCreateInput);

    const response = await validateV3Survey({
      body: { operation: "create", data: createBody },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toMatchObject({
      valid: true,
      operation: "create",
      invalid_params: [],
    });
  });

  test("validates patch input against the authorized survey", async () => {
    const response = await validateV3Survey({
      body: { operation: "patch", surveyId: validSurveyId, data: { name: "" } },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    // See the create-branch note above: the patch dry run is gated at "read" too.
    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith({
      surveyId: validSurveyId,
      authentication,
      access: "read",
      requestId,
      instance,
    });
    expect(vi.mocked(prepareV3SurveyPatchInput)).toHaveBeenCalledWith(
      survey,
      { name: "" },
      {
        reportedVisibility: expect.objectContaining({ visibility: "workspace" }),
        // A body without blocks cannot change a date question's order, so responses are not read.
        hasResponses: false,
      }
    );
    expect(await readJson(response)).toEqual({
      data: {
        valid: false,
        operation: "patch",
        invalid_params: [{ name: "name", reason: "Required" }],
      },
    });
  });

  test("returns authorization responses while validating patch input", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await validateV3Survey({
      body: { operation: "patch", surveyId: validSurveyId, data: {} },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(prepareV3SurveyPatchInput)).not.toHaveBeenCalled();
  });

  test("returns bad requests for invalid validation input", async () => {
    const response = await validateV3SurveyFromRawInput({
      body: { operation: "patch", data: {} },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
    expect(vi.mocked(prepareV3SurveyPatchInput)).not.toHaveBeenCalled();
    expect(await readJson(response)).toMatchObject({
      invalid_params: [
        expect.objectContaining({
          name: "surveyId",
        }),
      ],
    });
  });

  test("maps database errors during validation", async () => {
    vi.mocked(getAuthorizedV3Survey).mockRejectedValue(new DatabaseError("db down"));

    const response = await validateV3Survey({
      body: { operation: "patch", surveyId: validSurveyId, data: {} },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(500);
  });
});

describe("editV3SurveyBlocksResponse", () => {
  const blockA = { id: "blk_a", name: "A", elements: [] };
  const blockB = { id: "blk_b", name: "B", elements: [] };
  const serializedWithBlocks = { id: "survey_1", name: "Customer Survey", blocks: [blockA, blockB] };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(patchV3Survey, { partial: true, deep: true }).mockResolvedValue(updatedSurvey);
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockImplementation((input) =>
      input.name === "Updated Survey" ? serializedUpdatedSurvey : serializedWithBlocks
    );
  });

  const call = (body: unknown, auditLog?: TV3AuditLog): Promise<Response> =>
    editV3SurveyBlocksResponse({
      surveyId: "survey_1",
      body,
      authentication,
      requestId,
      instance,
      auditLog,
    });

  test("authorizes the survey at readWrite before any op is applied", async () => {
    // The level is set once in the shared pipeline; this pins it from the block endpoint's side so a
    // per-operation refactor that lowered it to `read` would fail here, not only on the PATCH test.
    await call({ ops: [{ op: "remove", id: "blk_b" }] });

    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: "survey_1", access: "readWrite" })
    );
  });

  test("splices the ops into the stored blocks and writes the whole array once", async () => {
    const auditLog = {} as TV3AuditLog;
    const replacement = { id: "blk_a", name: "A renamed", elements: [] };

    const response = await call({ ops: [{ op: "update", id: "blk_a", block: replacement }] }, auditLog);

    expect(response.status).toBe(200);
    // No caller precondition, so the pipeline supplies its own — the survey as this request read it. A
    // concurrent writer then costs a 409 instead of a silently dropped block.
    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(
      survey,
      { blocks: [replacement, blockB] },
      {
        requestId,
        organizationId: "org_1",
        precondition: { expectedUpdatedAt: survey.updatedAt },
        reportedVisibility: expect.anything(),
        // ENG-3282: the caller's visible-survey clause, for targeting references.
        visibleSurveyWhere: expect.any(Object),
        targetingActor: expect.any(Object),
        // ENG-3641: the write report the custom CSS warnings come back through.
        report: {},
        // The custom CSS budget's principal: this fixture's authentication names no user or key.
        customCssPrincipal: "api_key_1",
        actor: { type: "apiKey", id: "api_key_1" },
      }
    );
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
      oldObject: serializedWithBlocks,
      newObject: serializedUpdatedSurvey,
    });
  });

  test("hands the option texts it unlocked to the patch (ADR 0069)", async () => {
    const unlockedOptionTexts = [{ elementId: "q1", list: "choices", optionId: "c1", language: "en" }];

    const response = await call({ ops: [{ op: "remove", id: "blk_b" }], unlockedOptionTexts });

    expect(response.status).toBe(200);
    expect(vi.mocked(patchV3Survey).mock.calls[0][1]).toMatchObject({ unlockedOptionTexts });
  });

  test("remaps a CTA buttonUrl rejection into the op that produced the block", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([
        {
          name: "blocks.0.elements.0.buttonUrl",
          reason: "tel: link must include a valid phone number",
        },
      ])
    );
    const replacement = {
      id: "blk_a",
      name: "A",
      elements: [
        {
          id: "cta1",
          type: "cta",
          headline: { "en-US": "Call" },
          required: false,
          buttonExternal: true,
          buttonUrl: "tel:call-us",
          ctaButtonLabel: { "en-US": "Call" },
        },
      ],
    };

    const response = await call({ ops: [{ op: "update", id: "blk_a", block: replacement }] });

    expect(response.status).toBe(422);
    expect(await readJson(response)).toMatchObject({
      invalid_params: [
        {
          name: "ops.0.block.elements.0.buttonUrl",
          reason: "tel: link must include a valid phone number",
        },
      ],
    });
  });

  test("generates an id for an inserted block that omits one, like create does", async () => {
    // Every block id a caller has seen is server-generated, so omitting it on insert is the natural
    // assumption — and create already mints one. Requiring it here was an inconsistency.
    await call({ ops: [{ op: "insert", block: { name: "No id" }, position: { type: "end" } }] });

    const [, input] = vi.mocked(patchV3Survey).mock.calls[0];
    const blocks = (input as { blocks: { id: string; name?: string }[] }).blocks;
    const inserted = blocks[blocks.length - 1];

    expect(inserted.name).toBe("No id");
    expect(inserted.id).toMatch(/^[0-9a-z]+$/);
    expect(inserted.id.length).toBeGreaterThan(8);
  });

  test("generates every id an inserted block leaves out, down to its conditions (ENG-7264)", async () => {
    await call({
      ops: [
        {
          op: "insert",
          position: { type: "end" },
          block: {
            name: "No ids",
            elements: [
              {
                type: "multipleChoiceSingle",
                headline: { "en-US": "Pick" },
                required: true,
                choices: [{ label: { "en-US": "Yes" } }],
              },
            ],
            logic: [
              {
                conditions: { connector: "and", conditions: [] },
                actions: [{ objective: "markLowQuality" }],
              },
            ],
          },
        },
      ],
    });

    const [, input] = vi.mocked(patchV3Survey).mock.calls[0];
    const inserted = (input as { blocks: unknown[] }).blocks.at(-1);
    expect(inserted).toMatchObject({
      elements: [{ id: expect.stringMatching(/^[0-9a-z]+$/), choices: [{ id: expect.any(String) }] }],
      logic: [
        {
          id: expect.any(String),
          conditions: { id: expect.any(String) },
          actions: [{ id: expect.any(String) }],
        },
      ],
    });
  });

  test("keeps an explicit id so a later op can anchor after the new block", async () => {
    await call({
      ops: [
        { op: "insert", block: { id: "blk_explicit", name: "A" }, position: { type: "start" } },
        { op: "insert", block: { name: "B" }, position: { type: "after", blockId: "blk_explicit" } },
      ],
    });

    const [, input] = vi.mocked(patchV3Survey).mock.calls[0];
    const ids = (input as { blocks: { id: string }[] }).blocks.map((b) => b.id);
    expect(ids[0]).toBe("blk_explicit");
    expect(ids[1]).not.toBe("blk_explicit");
  });

  test("forwards expectedUpdatedAt as a write precondition", async () => {
    // Matches the fixture's updatedAt: the precondition is now evaluated before the method, so a
    // mismatching one never reaches patchV3Survey (that case is the 409 test below).
    await call({
      ops: [{ op: "remove", id: "blk_b" }],
      expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(
      survey,
      { blocks: [blockA] },
      {
        requestId,
        organizationId: "org_1",
        precondition: { expectedUpdatedAt: new Date("2026-01-01T00:00:00.000Z") },
        reportedVisibility: expect.anything(),
        // ENG-3282: the caller's visible-survey clause, for targeting references.
        visibleSurveyWhere: expect.any(Object),
        targetingActor: expect.any(Object),
        // ENG-3641: the write report the custom CSS warnings come back through.
        report: {},
        // The custom CSS budget's principal: this fixture's authentication names no user or key.
        customCssPrincipal: "api_key_1",
        actor: { type: "apiKey", id: "api_key_1" },
      }
    );
  });

  test("refuses an oversized ops array with one issue, before touching the survey", async () => {
    // Zod would report one issue per element; a 2 MB body of junk must not come back as a 2 MB 400.
    const response = await call({ ops: Array.from({ length: 5000 }, () => 0) });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "ops" })]);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
  });

  test("remaps a stored-survey problem onto the block's stored index after a remove", async () => {
    // Removing blk_a leaves blk_b at post-op index 0; the caller's GET shows it at blocks.1.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyStoredDocumentError([{ name: "blocks.0.elements.0.headline", reason: "bad" }])
    );

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "blocks.1.elements.0.headline" })]);
  });

  test("returns 400 for a malformed envelope without touching the survey", async () => {
    const response = await call({ ops: [] });

    expect(response.status).toBe(400);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("returns 422 for an op that cannot apply, and does not write", async () => {
    const response = await call({ ops: [{ op: "remove", id: "blk_zz" }] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "ops.0.id", code: "dangling_reference" }),
    ]);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("answers a stale precondition with 409 even when the op could not have applied", async () => {
    // The commonest reason an op fails to resolve is that the survey moved on — which is exactly what
    // the caller's `expectedUpdatedAt` is asking about. RFC 9110 evaluates the precondition before
    // the method, so the honest answer is 409 re-read-and-retry, not a 422 blaming the request.
    const response = await call({
      ops: [{ op: "remove", id: "blk_zz" }],
      expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
    });

    expect(response.status).toBe(409);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("refuses to edit by id when the stored survey repeats a block id", async () => {
    // `findIndex` would act on whichever copy comes first — a guess. Refused as a stored-survey
    // problem before anything is applied, with both positions named.
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockReturnValue({
      ...serializedWithBlocks,
      blocks: [blockA, { ...blockB, id: "blk_a" }],
    });

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(body.invalid_params).toEqual([
      expect.objectContaining({
        name: "blocks.1.id",
        code: "duplicate_identifier",
        identifier: "blk_a",
        firstUsedAt: "blocks.0.id",
      }),
    ]);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("reports a legacy question-based survey as a state error, not a 400", async () => {
    // Without the guard the serializer throws and this answers 400, blaming the caller for a
    // property of the stored survey — and contradicting the documented 422.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, questions: [{ id: "legacy" }] },
      authResult,
      response: null,
    });

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("passes an authorization response straight through", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: new Response(null, { status: 403 }),
    });

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(403);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("refuses an archived survey", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, archivedAt: new Date() },
      authResult,
      response: null,
    });

    const response = await call({ ops: [{ op: "remove", id: "blk_a" }] });

    expect(response.status).toBe(422);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("remaps a downstream blocks.<i> path onto the op that produced it", async () => {
    // Otherwise the caller gets "blocks.1.elements.0.headline" for an array it never sent.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([
        { name: "blocks.1.elements.0.headline", reason: "bad", code: "missing_translation" },
        { name: "blocks.0.logic.0", reason: "untouched block keeps its path" },
      ])
    );

    const response = await call({
      ops: [{ op: "insert", block: { id: "blk_new" }, position: { type: "after", blockId: "blk_a" } }],
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "ops.0.block.elements.0.headline" }),
      expect.objectContaining({ name: "blocks.0.logic.0" }),
    ]);
  });

  test("maps a race the compare-and-set catches to 409 with both timestamps", async () => {
    // The pre-flight passes (precondition matches the fixture), then the UPDATE's own `where` finds the
    // row moved on. That is the genuine race the CAS exists for, and it must surface the live value.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyStaleError(
        new Date("2026-01-01T00:00:00.000Z"),
        new Date("2026-04-21T11:30:00.000Z"),
        "write"
      )
    );

    const response = await call({
      ops: [{ op: "remove", id: "blk_b" }],
      expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("conflict");
    expect(body.details).toEqual({
      expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
      currentUpdatedAt: "2026-04-21T11:30:00.000Z",
    });
  });

  test("maps a targeting change made since the read to 409 (ENG-7269)", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(new V3SurveyTargetingChangedError());

    const response = await call({ ops: [{ op: "remove", id: "blk_b" }] });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "The survey's targeting changed since it was read. Re-read the survey and retry."
    );
  });

  test("maps a spent segment budget to 429 with the limiter's message and Retry-After (ENG-7746)", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyTargetingRateLimitedError(
        new TooManyRequestsError("Maximum number of requests reached. Please try again in 30 seconds.", 30)
      )
    );

    const response = await call({ ops: [{ op: "remove", id: "blk_b" }] });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect((await response.json()).detail).toBe(
      "Maximum number of requests reached. Please try again in 30 seconds."
    );
  });

  test("maps a brand kit change made since the read to 409 (ENG-7670)", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(new V3SurveyBrandKitChangedError());

    const response = await call({ ops: [{ op: "remove", id: "blk_b" }] });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "The survey's brand kit changed since it was read. Re-read the survey and retry."
    );
  });
});

describe("setV3SurveyBlockOrderResponse", () => {
  const blockA = { id: "blk_a", name: "A", elements: [] };
  const blockB = { id: "blk_b", name: "B", elements: [] };
  const serializedWithBlocks = { id: "survey_1", name: "Customer Survey", blocks: [blockA, blockB] };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(patchV3Survey, { partial: true, deep: true }).mockResolvedValue(updatedSurvey);
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockImplementation((input) =>
      input.name === "Updated Survey" ? serializedUpdatedSurvey : serializedWithBlocks
    );
  });

  const call = (body: unknown, auditLog?: TV3AuditLog): Promise<Response> =>
    setV3SurveyBlockOrderResponse({
      surveyId: "survey_1",
      body,
      authentication,
      requestId,
      instance,
      auditLog,
    });

  test("authorizes the survey at readWrite before the order is applied", async () => {
    await call({ order: ["blk_b", "blk_a"] });

    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: "survey_1", access: "readWrite" })
    );
  });

  test("applies a permutation", async () => {
    const response = await call({ order: ["blk_b", "blk_a"] });

    expect(response.status).toBe(200);
    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(
      survey,
      { blocks: [blockB, blockA] },
      {
        requestId,
        organizationId: "org_1",
        precondition: { expectedUpdatedAt: survey.updatedAt },
        reportedVisibility: expect.anything(),
        // ENG-3282: the caller's visible-survey clause, for targeting references.
        visibleSurveyWhere: expect.any(Object),
        targetingActor: expect.any(Object),
        // ENG-3641: the write report the custom CSS warnings come back through.
        report: {},
        // The custom CSS budget's principal: this fixture's authentication names no user or key.
        customCssPrincipal: "api_key_1",
        actor: { type: "apiKey", id: "api_key_1" },
      }
    );
  });

  test("remaps a downstream blocks.<i> path onto the block's stored index", async () => {
    // Validation ran on the reordered array, where blk_a sits at index 1; GET shows it at blocks.0.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([{ name: "blocks.1.logic.0", reason: "bad" }])
    );

    const response = await call({ order: ["blk_b", "blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "blocks.0.logic.0" })]);
  });

  test("numbers a block named in the reason by its stored position, like the path", async () => {
    // ENG-7013: validation ran on [blk_b, blk_a]; blk_a at post-reorder index 1 is stored block 0.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([
        {
          name: "blocks.1.logic",
          reason: "Conditional Logic: Cyclic logic detected in block 2 (A).",
        },
      ])
    );

    const response = await call({ order: ["blk_b", "blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({
        name: "blocks.0.logic",
        reason: "Conditional Logic: Cyclic logic detected in block 1 (A).",
      }),
    ]);
  });

  test("refuses an oversized order with one issue, before touching the survey", async () => {
    const response = await call({ order: Array.from({ length: 5000 }, () => 0) });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "order" })]);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
  });

  test("skips the write when the order already matches, so updatedAt does not move", async () => {
    // A no-op write would bump updatedAt and invalidate every other caller's precondition, which
    // would make this endpoint's advertised idempotence false.
    const auditLog = {} as TV3AuditLog;

    const response = await call({ order: ["blk_a", "blk_b"] }, auditLog);

    expect(response.status).toBe(200);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
    expect(auditLog).toMatchObject({ oldObject: serializedWithBlocks, newObject: serializedWithBlocks });
  });

  test("refuses to reorder when the stored survey repeats a block id, instead of dropping one", async () => {
    // `reorderSurveyBlocks` keys by id, so a duplicate collapses and a permutation of the unique ids
    // passes — one block shorter, and validation never sees it because the result IS unique. Silent
    // loss of a block is the failure these endpoints exist to prevent.
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockReturnValue({
      ...serializedWithBlocks,
      blocks: [blockA, { ...blockB, id: "blk_a" }, { id: "blk_c", name: "C", elements: [] }],
    });

    const response = await call({ order: ["blk_c", "blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(body.invalid_params[0]).toMatchObject({ name: "blocks.1.id", code: "duplicate_identifier" });
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("rejects a stale precondition even when the order would not change anything", async () => {
    // RFC 9110 evaluates the precondition before the method. Short-circuiting the no-op write first
    // would answer a caller whose view is out of date with 200, which reads as confirmation that
    // nothing moved — the precise false reassurance the precondition exists to prevent.
    const response = await call({
      order: ["blk_a", "blk_b"],
      expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
    });

    expect(response.status).toBe(409);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("rejects an order that is not a permutation", async () => {
    const response = await call({ order: ["blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "order", code: "missing_required_field", missingId: "blk_b" }),
    ]);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("returns 400 when the body is malformed", async () => {
    const response = await call({ order: "not-an-array" });

    expect(response.status).toBe(400);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
  });
});

describe("listV3Surveys visibility (ENG-3282)", () => {
  const enforcedMember = {
    actorContext: { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "user_1" },
    gates: { entitled: true, ready: true },
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mockListQuery();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getSurveyCount).mockResolvedValue(2);
    vi.mocked(getWorkspaceSurveyCount).mockResolvedValue(2);
    vi.mocked(serializeV3SurveyListItem).mockImplementation(
      (row) => ({ id: row.id }) as ReturnType<typeof serializeV3SurveyListItem>
    );
  });

  afterEach(() => {
    visibilityOverride.context = null;
  });

  test("scopes the page and both counts with the caller's context", async () => {
    visibilityOverride.context = enforcedMember;
    mockListQuery({ visibilityFilter: { visibility: ["restricted"] } });
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [],
      nextCursor: null,
    });
    vi.mocked(filterReadableSurveyIds).mockResolvedValue(new Set());

    await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

    expect(getSurveyListPage).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({
        actorContext: enforcedMember.actorContext,
        visibilityFilter: { visibility: ["restricted"] },
      })
    );
    expect(getSurveyCount).toHaveBeenCalledWith(workspaceId, {}, enforcedMember.actorContext, {
      visibility: ["restricted"],
    });
    expect(getWorkspaceSurveyCount).toHaveBeenCalledWith(workspaceId, enforcedMember.actorContext);
  });

  test("drops and counts a row the graph denies even though the SQL predicate admitted it", async () => {
    visibilityOverride.context = enforcedMember;
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_ok" }, { id: "survey_leak" }],
      nextCursor: null,
    });
    vi.mocked(filterReadableSurveyIds).mockResolvedValue(new Set(["survey_ok"]));

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

    expect(filterReadableSurveyIds).toHaveBeenCalledWith({ type: "user", id: "user_1" }, [
      "survey_ok",
      "survey_leak",
    ]);
    expect(recordSurveyListPredicateMismatch).toHaveBeenCalledWith(1);
    expect((await readJson(response)).data).toEqual([{ id: "survey_ok" }]);
  });

  test("confirms only settled rows against the graph: a pending one is decided from PostgreSQL", async () => {
    visibilityOverride.context = enforcedMember;
    const settled = { visibilityProjectedVersion: 1, visibilityVersion: 1 };
    vi.mocked(getSurveyListPage).mockResolvedValue({
      surveys: [
        { id: "survey_ok", ...settled },
        // Just created: its initial projection, so the graph holds nothing for it yet.
        { id: "survey_fresh", visibilityProjectedVersion: -1, visibilityVersion: 0 },
        { id: "survey_leak", ...settled },
      ],
      nextCursor: null,
    } as never);
    vi.mocked(filterReadableSurveyIds).mockResolvedValue(new Set(["survey_ok"]));

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

    expect(filterReadableSurveyIds).toHaveBeenCalledWith({ type: "user", id: "user_1" }, [
      "survey_ok",
      "survey_leak",
    ]);
    expect(recordSurveyListPredicateMismatch).toHaveBeenCalledWith(1);
    expect((await readJson(response)).data).toEqual([{ id: "survey_ok" }, { id: "survey_fresh" }]);
  });

  test("skips the bulk check entirely while visibility is not enforced", async () => {
    vi.mocked(getSurveyListPage, { partial: true, deep: true }).mockResolvedValue({
      surveys: [{ id: "survey_ok" }],
      nextCursor: null,
    });

    await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(filterReadableSurveyIds).not.toHaveBeenCalled();
  });

  test("refuses the owner filter for an API key with 400", async () => {
    mockListQuery({ visibilityFilter: { owner: ["me"] } });

    const response = await listV3Surveys({
      searchParams: new URLSearchParams({ workspaceId }),
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "filter[owner][in]" }),
    ]);
    expect(getSurveyListPage).not.toHaveBeenCalled();
  });
});

describe("custom CSS (ENG-3641)", () => {
  const otherWorkspaceSurvey = { ...survey, id: "survey_2", workspaceId: "tz4a98xxat96iws9zmbrgjzz" };
  const cssWarning = {
    code: "import_removed",
    scope: "survey",
    appearance: "light",
    line: 1,
    column: 1,
    reason: "@import is not supported",
  } as const;
  const cssError = {
    code: "syntax_error",
    scope: "survey",
    appearance: "light",
    line: 2,
    column: 5,
    reason: "Unexpected token",
  } as const;
  const customCssBody = (overrides: Record<string, unknown> = {}) => ({
    operation: "customCss" as const,
    workspaceId,
    scope: "survey" as const,
    data: { customCss: { light: "a{}", dark: null } },
    ...overrides,
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(getAuthorizedV3Survey).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    } as never);
    vi.mocked(previewCustomCss).mockReturnValue({
      ok: true,
      compiled: { light: "@layer fb-survey{a}", dark: null },
      warnings: [cssWarning],
    });
    vi.mocked(prepareV3SurveyCreateInput).mockReturnValue({
      ok: true,
      document: parsedCreateBody,
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
    } as never);
    vi.mocked(prepareV3SurveyPatchInput).mockReturnValue({ ok: true, languageRequests: [] } as never);
  });

  describe("validate operation customCss", () => {
    test("needs workspace read only, returns compiled CSS and warnings, and writes nothing", async () => {
      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody(),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(200);
      expect(vi.mocked(requireV3WorkspaceAccess)).toHaveBeenCalledWith(
        authentication,
        workspaceId,
        "read",
        requestId,
        instance
      );
      // No creative type: the survey root, `#fbjs`.
      expect(previewCustomCss).toHaveBeenCalledWith("survey", { light: "a{}", dark: null }, undefined);
      expect(await readJson(response)).toEqual({
        data: {
          valid: true,
          operation: "customCss",
          invalid_params: [],
          customCss: { light: "@layer fb-survey{a}", dark: null },
          warnings: [cssWarning],
        },
      });
      expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
      expect(vi.mocked(createV3Survey)).not.toHaveBeenCalled();
    });

    test("a rejected CSS returns errors and invalid_params and no compiled output", async () => {
      vi.mocked(previewCustomCss).mockReturnValue({ ok: false, errors: [cssError] });

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody({ scope: "workspace" }),
        authentication,
        requestId,
        instance,
      } as never);

      const body = await readJson(response);
      expect(body.data).toEqual({
        valid: false,
        operation: "customCss",
        invalid_params: [{ name: "customCss.light", reason: "Unexpected token (line 2, column 5)" }],
        errors: [cssError],
      });
      expect(body.data).not.toHaveProperty("customCss");
    });

    test("without workspace read access nothing is processed", async () => {
      vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(problemForbidden(requestId, "nope", instance));

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody(),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(403);
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("a named survey needs read access to it, including a private survey", async () => {
      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      vi.mocked(getAuthorizedV3Survey).mockResolvedValue({
        survey: null,
        authResult: null,
        response: problemForbidden(requestId, "You are not authorized to access this resource", instance),
      } as never);

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody({ surveyId: validSurveyId }),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(403);
      expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith(
        expect.objectContaining({ surveyId: validSurveyId, access: "read" })
      );
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("a survey from another workspace is refused like an unknown one", async () => {
      vi.mocked(getAuthorizedV3Survey).mockResolvedValue({
        survey: otherWorkspaceSurvey,
        authResult,
        response: null,
        visibility: RESOURCE_VISIBILITY,
      } as never);

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody({ surveyId: validSurveyId }),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(403);
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("spends the principal's custom CSS budget first; a spent budget is a 429 and nothing runs", async () => {
      const cssKey = { apiKeyId: "key_css", organizationId: "org_1", workspacePermissions: [] } as never;
      vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));

      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody(),
        authentication: cssKey,
        requestId,
        instance,
      } as never);

      expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "key_css");
      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("30");
      expect(requireV3WorkspaceAccess).not.toHaveBeenCalled();
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("a creative type compiles the CSS for that creative's root element, as it is delivered", async () => {
      // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
      const response = await validateV3Survey({
        body: customCssBody({ creativeType: "banner" }),
        authentication,
        requestId,
        instance,
      } as never);

      expect(response.status).toBe(200);
      expect(previewCustomCss).toHaveBeenCalledWith(
        "survey",
        { light: "a{}", dark: null },
        { type: "class", name: "fb-creative-banner" }
      );
      expect((await readJson(response)).data).toMatchObject({
        valid: true,
        customCss: { light: "@layer fb-survey{a}", dark: null },
      });
    });

    test("a Pop-up's CSS is accepted and compiled for the Pop-up's root element", async () => {
      const response = await validateV3SurveyFromRawInput({
        body: customCssBody({ creativeType: "popup" }),
        authentication,
        requestId,
        instance,
      });

      expect(response.status).toBe(200);
      expect(previewCustomCss).toHaveBeenCalledWith(
        "survey",
        { light: "a{}", dark: null },
        { type: "class", name: "fb-creative-popup" }
      );
    });

    test("the raw entry point rejects compiled output and a surveyId on workspace scope", async () => {
      for (const body of [
        customCssBody({ data: { customCss: { light: "a{}", dark: null, compiled: "x" } } }),
        customCssBody({ scope: "workspace", surveyId: validSurveyId }),
        customCssBody({ data: { customCss: { light: "a{}" } } }),
        customCssBody({ scope: "workspace", creativeType: "feedbackButton" }),
        customCssBody({ surveyId: validSurveyId, creativeType: "feedbackButton" }),
        customCssBody({ creativeType: "drawer" }),
      ]) {
        const response = await validateV3SurveyFromRawInput({ body, authentication, requestId, instance });
        expect(response.status).toBe(400);
      }
      expect(previewCustomCss).not.toHaveBeenCalled();
    });
  });

  describe("create and patch validation", () => {
    test("process customCss additively when the payload carries it", async () => {
      const response = await validateV3Survey({
        body: { operation: "create", data: { ...createBody, customCss: { light: "a{}", dark: null } } },
        authentication,
        requestId,
        instance,
      } as never);

      expect((await readJson(response)).data).toMatchObject({
        valid: true,
        operation: "create",
        customCss: { light: "@layer fb-survey{a}", dark: null },
        warnings: [cssWarning],
      });
    });

    test("spend the custom CSS budget only when the payload carries customCss", async () => {
      const session = { user: { id: "user_css" }, expires: "2099-01-01" } as never;
      await validateV3Survey({
        body: { operation: "patch", surveyId: validSurveyId, data: { name: "x" } },
        authentication: session,
        requestId,
        instance,
      } as never);
      expect(applyRateLimit).not.toHaveBeenCalled();

      vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down"));
      const response = await validateV3Survey({
        body: { operation: "create", data: { ...createBody, customCss: { light: "a{}", dark: null } } },
        authentication: session,
        requestId,
        instance,
      } as never);

      expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "user_css");
      expect(response.status).toBe(429);
      expect(previewCustomCss).not.toHaveBeenCalled();
    });

    test("leave a payload without customCss exactly as before", async () => {
      const response = await validateV3Survey({
        body: { operation: "patch", surveyId: validSurveyId, data: { name: "x" } },
        authentication,
        requestId,
        instance,
      } as never);

      expect(previewCustomCss).not.toHaveBeenCalled();
      expect((await readJson(response)).data).toEqual({
        valid: true,
        operation: "patch",
        invalid_params: [],
        languages: [],
      });
    });

    test("report a CSS failure as invalid, with no compiled output", async () => {
      vi.mocked(previewCustomCss).mockReturnValue({ ok: false, errors: [cssError] });

      const response = await validateV3Survey({
        body: {
          operation: "patch",
          surveyId: validSurveyId,
          data: { customCss: { light: "a{", dark: null } },
        },
        authentication,
        requestId,
        instance,
      } as never);

      const { data } = await readJson(response);
      expect(data).toMatchObject({ valid: false, operation: "patch", errors: [cssError] });
      expect(data).toHaveProperty("invalid_params", [
        { name: "customCss.light", reason: "Unexpected token (line 2, column 5)" },
      ]);
      expect(data).not.toHaveProperty("customCss");
    });
  });

  describe("writes", () => {
    test("create maps a plan refusal to 403 custom_css_plan_required", async () => {
      vi.mocked(createV3Survey).mockRejectedValue(new V3CustomCssPlanRequiredError());

      const response = await createV3SurveyResponse({
        body: parsedCreateBody,
        authentication,
        requestId,
        instance,
      });

      expect(response.status).toBe(403);
      expect(await readJson(response)).toMatchObject({ code: "custom_css_plan_required" });
    });

    test("create maps rejected CSS to 422 with the processor's errors in details", async () => {
      vi.mocked(createV3Survey).mockRejectedValue(new V3CustomCssInvalidError([cssError]));

      const response = await createV3SurveyResponse({
        body: parsedCreateBody,
        authentication,
        requestId,
        instance,
      });

      expect(response.status).toBe(422);
      expect(await readJson(response)).toMatchObject({
        code: "unprocessable_content",
        invalid_params: [{ name: "customCss.light" }],
        details: { errors: [cssError] },
      });
    });

    test("create returns the warnings beside data when CSS was processed", async () => {
      vi.mocked(createV3Survey).mockImplementation((_body, _auth, _req, _org, options) => {
        options!.report!.customCssWarnings = [cssWarning];
        return Promise.resolve(survey as never);
      });
      vi.mocked(serializeV3SurveyResource).mockReturnValue(serializedSurvey as never);

      const response = await createV3SurveyResponse({
        body: parsedCreateBody,
        authentication,
        requestId,
        instance,
      });

      expect(response.status).toBe(201);
      expect(await readJson(response)).toEqual({ data: serializedSurvey, warnings: [cssWarning] });
    });

    test("patch returns the warnings beside data, and maps a plan refusal to 403", async () => {
      vi.mocked(serializeV3SurveyResource).mockReturnValue(serializedSurvey as never);
      vi.mocked(patchV3Survey).mockImplementation((...args: unknown[]) => {
        (args[2] as { report: { customCssWarnings?: unknown[] } }).report.customCssWarnings = [cssWarning];
        return Promise.resolve(updatedSurvey as never);
      });

      const ok = await patchV3SurveyResponse({
        surveyId: "survey_1",
        body: { customCss: { light: "a{}", dark: null } },
        authentication,
        requestId,
        instance,
      });
      expect(await readJson(ok)).toEqual({ data: serializedSurvey, warnings: [cssWarning] });

      vi.mocked(patchV3Survey).mockRejectedValue(new V3CustomCssPlanRequiredError());
      const refused = await patchV3SurveyResponse({
        surveyId: "survey_1",
        body: { customCss: { light: "b{}", dark: null } },
        authentication,
        requestId,
        instance,
      });
      expect(refused.status).toBe(403);
      expect(await readJson(refused)).toMatchObject({ code: "custom_css_plan_required" });
    });
  });
});

// ENG-7661: a survey's kit answers 403/404 as the kit itself does, not 422.
describe("a survey's brand kit the caller can't use", () => {
  const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  const kitId = "clkit00000000000000000002";

  test.each([
    ["not_found", 404],
    ["not_available", 403],
  ] as const)("%s answers %i on create and patch", (reason, status) => {
    const error = new BrandKitNotUsableError(reason, kitId);
    const created = mapV3SurveyCreateError(error, { log, requestId: "req_1", instance: "/api/v3/surveys" });
    const patched = mapV3SurveyPatchError(error, {
      log,
      requestId: "req_1",
      instance: "/api/v3/surveys/s1",
      workspaceId: "ws_1",
    });

    expect(created.status).toBe(status);
    expect(patched.status).toBe(status);
  });
});
