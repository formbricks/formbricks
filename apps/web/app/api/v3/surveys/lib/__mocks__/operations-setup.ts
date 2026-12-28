import { vi } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getAuthorizedV3Survey } from "../../authorization";
import { parseV3SurveysListQuery } from "../../parse-v3-surveys-list-query";
import { patchV3Survey } from "../../patch-entry";
import { ZV3CreateSurveyBody } from "../../schemas";
import { serializeV3SurveyResource } from "../../serializers";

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

vi.mock("@/lib/authorization/resource-list", () => ({
  filterReadableSurveyIds: vi.fn(),
  filterWritableSurveyIds: vi.fn(),
}));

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

vi.mock("../../authorization", () => ({
  getAuthorizedV3Survey: vi.fn(),
}));

vi.mock("../../create", async () => {
  const actual = await vi.importActual<typeof import("../../create")>("../../create");
  return {
    ...actual,
    createV3Survey: vi.fn(),
  };
});

vi.mock("../../parse-v3-surveys-list-query", () => ({
  parseV3SurveysListQuery: vi.fn(),
}));

// The precondition and the errors it maps are the real ones (`patch-write-outcomes.ts`): operations.ts
// branches on `instanceof`, and a no-op precondition would let a stale no-write call through unnoticed.
vi.mock("../../patch-entry", () => ({ patchV3Survey: vi.fn() }));

// ENG-6930: library linking by key reads the database; its own suite covers it.
// A pass-through by default: `vi.resetAllMocks()` restores this implementation rather than clearing it.
vi.mock("../../embedded-fields-library", () => ({
  resolveV3EmbeddedFieldLibraryKeys: vi.fn((_workspaceId: string, input: unknown) =>
    Promise.resolve({
      ok: true,
      input,
    })
  ),
}));

vi.mock("../../prepare", () => ({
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

vi.mock("../../visibility-context", () => ({
  resolveV3SurveyResourceVisibility: () => Promise.resolve(RESOURCE_VISIBILITY),
  resolveV3SurveyVisibilityContext: () => Promise.resolve(visibilityOverride.context ?? VISIBILITY_CONTEXT),
}));

vi.mock("../../serializers", async () => {
  const actual = await vi.importActual<typeof import("../../serializers")>("../../serializers");
  return {
    ...actual,
    serializeV3SurveyFullListItem: vi.fn(),
    serializeV3SurveyListItem: vi.fn(),
    serializeV3SurveyResource: vi.fn(),
  };
});

export const workspaceId = "tz4a98xxat96iws9zmbrgj3a";
export const validSurveyId = "tz4a98xxat96iws9zmbrgj4c";
export const requestId = "req_123";
export const instance = "/api/v3/surveys";
export const authentication: TV3Authentication = {
  type: "apiKey",
  apiKeyId: "api_key_1",
  organizationId: "org_1",
  workspacePermissions: [],
  organizationAccess: { accessControl: { read: false, write: false } },
};
export const sessionAuthentication = {
  user: { id: "user_1", email: "user@example.com", name: "User" },
  expires: "2026-05-01",
} as TV3Authentication;
export const authResult = { workspaceId, organizationId: "org_1" };
export const survey: Pick<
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
export const serializedSurvey = {
  id: "survey_1",
  name: "Customer Survey",
};
export const updatedSurvey = {
  ...survey,
  name: "Updated Survey",
};
export const serializedUpdatedSurvey = {
  id: "survey_1",
  name: "Updated Survey",
};
export const createBody = {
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
export const parsedCreateBody = ZV3CreateSurveyBody.parse(createBody);

export function mockListQuery(overrides: Record<string, unknown> = {}) {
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

export const blockA = { id: "blk_a", name: "A", elements: [] };

export const blockB = { id: "blk_b", name: "B", elements: [] };

export const serializedWithBlocks = { id: "survey_1", name: "Customer Survey", blocks: [blockA, blockB] };

export const resetOperationsMocks = () => {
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
};

export { RESOURCE_VISIBILITY, VISIBILITY_CONTEXT, visibilityOverride };
