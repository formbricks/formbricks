import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { resolveBodyIds } from "@/app/api/v1/management/lib/workspace-resolver";
import { can } from "@/lib/authorization";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { updateSurveyInput } from "@/lib/survey/__mock__/survey.mock";
import { createSurvey, getSurvey, updateSurvey } from "@/lib/survey/service";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { PUT } from "./[surveyId]/route";

/**
 * `withV1ApiWrapper` is reduced to its handler: authentication, rate limiting and audit logging are
 * orthogonal to the stored CTA URL handling this file proves for the v1 PUT (ENG-2586).
 */
// Survey visibility (ENG-3282) is not enforced here: the readiness marker is off, not read from a database.
vi.mock("@/lib/authzed/scope-readiness", () => ({
  isSurveyVisibilityReady: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));

vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/lib/organization/service", () => ({ getOrganizationByWorkspaceId: vi.fn() }));
vi.mock("@/lib/survey/service", () => ({
  createSurvey: vi.fn(),
  getSurvey: vi.fn(),
  updateSurvey: vi.fn(),
}));
vi.mock("@/app/api/v1/management/lib/workspace-resolver", () => ({ resolveBodyIds: vi.fn() }));
// The real `checkSurveyWritePermissions` runs; only the organization's entitlement lookups are stubbed.
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsSpamProtectionEnabled: vi.fn() }));
vi.mock("@/modules/survey/follow-ups/lib/utils", () => ({ getSurveyFollowUpsPermission: vi.fn() }));
vi.mock("@/modules/survey/lib/permission", () => ({ getExternalUrlsPermission: vi.fn() }));
vi.mock("@/app/api/v1/management/surveys/lib/surveys", () => ({ getSurveys: vi.fn() }));
vi.mock("@/app/api/v1/management/surveys/[surveyId]/lib/surveys", () => ({ deleteSurvey: vi.fn() }));
vi.mock("@/app/lib/api/legacy-environment-id", () => ({
  addLegacyEnvironmentId: vi.fn((value) => Promise.resolve(value)),
  addLegacyEnvironmentIdBestEffort: vi.fn((value) => Promise.resolve(value)),
  addLegacyEnvironmentIdToList: vi.fn((value) => Promise.resolve(value)),
}));
vi.mock("@/modules/storage/utils", () => ({ resolveStorageUrlsInObject: vi.fn((value) => value) }));
// Survey visibility (ENG-3282) is orthogonal here: an API key creates a workspace-visible, ownerless survey.
vi.mock("@/lib/survey/visibility/limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/survey/visibility/limit")>()),
  assertWorkspaceSurveyLimit: vi.fn(),
}));
vi.mock("@/lib/survey/visibility/creation", () => ({
  resolveSurveyCreationFacts: vi.fn(() => Promise.resolve({ ownerId: null, visibility: "workspace" })),
}));

const workspaceId = "clxworkspace00000000000001";
const apiKey = { apiKeyId: "key_1", workspacePermissions: [], organizationId: "org_1" };

const ctaBlock = (buttonUrl: string) => ({
  id: "clctablock0000000000000001",
  name: "CTA",
  elements: [
    {
      id: "cta_link",
      type: "cta",
      headline: { default: "Find out more" },
      required: false,
      buttonExternal: true,
      buttonUrl,
      ctaButtonLabel: { default: "Open" },
    },
  ],
});

// A live survey whose CTA URL predates today's format check (ENG-2586).
const storedSurvey = {
  ...updateSurveyInput,
  workspaceId,
  blocks: [...updateSurveyInput.blocks, ctaBlock("mailto:support")],
} as TSurvey;

const put = (body: Record<string, unknown>) =>
  (PUT as unknown as (args: object) => Promise<{ response: Response }>)({
    req: new Request(`http://localhost/api/v1/management/surveys/${storedSurvey.id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
    props: { params: Promise.resolve({ surveyId: storedSurvey.id }) },
    authentication: apiKey,
  });

beforeEach(() => {
  vi.mocked(can).mockReset();
  vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
  vi.mocked(getSurvey).mockResolvedValue(storedSurvey);
  vi.mocked(updateSurvey).mockReset();
  vi.mocked(updateSurvey).mockImplementation((survey) => Promise.resolve(survey));
  vi.mocked(createSurvey).mockReset();
  vi.mocked(createSurvey).mockImplementation((_workspaceId, survey) =>
    Promise.resolve({ ...storedSurvey, ...survey } as TSurvey)
  );
  vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({ id: "org_1" } as never);
  vi.mocked(resolveBodyIds).mockImplementation((body) =>
    Promise.resolve({
      ok: true,
      body: { ...body, workspaceId },
      alreadyAuthorized: false,
    })
  );
});

describe("PUT /api/v1/management/surveys/[surveyId] with a stored CTA URL", () => {
  test("an unrelated change keeps the stored URL", async () => {
    vi.mocked(can).mockResolvedValue(true);

    const { response } = await put({ name: "Renamed" });

    expect(response.status).toBe(200);
    expect(updateSurvey).toHaveBeenCalled();
  });

  test("a survey stored in the v1 questions model keeps its URL on an unrelated change", async () => {
    vi.mocked(can).mockResolvedValue(true);
    const { elements } = ctaBlock("mailto:support");
    vi.mocked(getSurvey).mockResolvedValue({
      ...storedSurvey,
      blocks: [],
      endings: [],
      questions: [{ ...elements[0], buttonLabel: elements[0].ctaButtonLabel }],
    } as unknown as TSurvey);

    const { response } = await put({ name: "Renamed" });

    expect(response.status).toBe(200);
    expect(updateSurvey).toHaveBeenCalled();
  });

  test("a questions-model survey re-sent with its questions unchanged keeps its URL", async () => {
    vi.mocked(can).mockResolvedValue(true);
    const { elements } = ctaBlock("mailto:support");
    const question = { ...elements[0], buttonLabel: elements[0].ctaButtonLabel };
    vi.mocked(getSurvey).mockResolvedValue({
      ...storedSurvey,
      blocks: [],
      endings: [],
      questions: [question],
    } as unknown as TSurvey);

    const { response } = await put({ questions: [question] });

    expect(response.status).toBe(200);
    expect(updateSurvey).toHaveBeenCalled();
  });

  test("a changed URL is refused before the write", async () => {
    vi.mocked(can).mockResolvedValue(true);

    const { response } = await put({ blocks: [...updateSurveyInput.blocks, ctaBlock("mailto:help")] });

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain("buttonUrl");
    expect(updateSurvey).not.toHaveBeenCalled();
  });
});
