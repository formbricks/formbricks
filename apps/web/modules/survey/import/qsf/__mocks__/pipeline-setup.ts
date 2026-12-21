import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, vi } from "vitest";
import type { TSurveyImportDraft } from "../../core/draft";
import { loadQsfFixture } from "../__fixtures__/load-fixture";
import { loadRecordedPlan, recordedGenerate } from "../__fixtures__/recorded-plans";
import { type TRunQsfImportParams, runQsfImport } from "../pipeline";
import { prepareQsfImport } from "../prepare";

const mocks = vi.hoisted(() => ({
  generateOrganizationAIObject: vi.fn(),
  getExternalUrlsPermission: vi.fn(),
  checkImportDraft: vi.fn<typeof import("../../core/final-gate").checkImportDraft>(),
  realCheckImportDraft: undefined as unknown as typeof import("../../core/final-gate").checkImportDraft,
}));

const aiTimeoutEnv = vi.hoisted(() => ({ multiplier: 1 }));

vi.mock("server-only", () => ({}));
// The draft's name is looked up in the workspace and suffixed in the user's language (English here).
vi.mock("@/lib/user/locale", () => ({ getUserLocaleOrDefault: vi.fn(() => Promise.resolve("en-US")) }));
vi.mock("@/lingodotdev/server", () => import("../../core/__fixtures__/lingodotdev-server-en-us"));
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...original,
    env: {
      ...original.env,
      get AI_TIMEOUT_MULTIPLIER() {
        return aiTimeoutEnv.multiplier;
      },
    },
  };
});
// Only the AI call is replaced; the reader, sanitizer, checks, assembly and the create's own checks run.
vi.mock("@/lib/ai/service", () => ({ generateOrganizationAIObject: mocks.generateOrganizationAIObject }));
vi.mock("@/modules/survey/lib/permission", () => ({
  getExternalUrlsPermission: mocks.getExternalUrlsPermission,
}));
vi.mock("../../core/final-gate", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/final-gate")>();
  mocks.realCheckImportDraft = original.checkImportDraft;
  return {
    ...original,
    checkImportDraft: mocks.checkImportDraft,
    // The pipeline's own way in: through the same mock, so a test can make the gate fail.
    checkImportDraftInSlices: (document: Parameters<typeof original.checkImportDraft>[0]) =>
      Promise.resolve(mocks.checkImportDraft(document)),
  };
});

const WORKSPACE_ID = "clxx1234567890123456789012";

const run = (fixture: string, overrides: Partial<TRunQsfImportParams> = {}) =>
  runQsfImport({
    prepared: prepareQsfImport(loadQsfFixture(fixture), fixture),
    workspaceId: WORKSPACE_ID,
    organizationId: "org_1",
    userId: "user_1",
    signal: new AbortController().signal,
    deadlineMs: 120_000,
    onProgress: vi.fn(),
    ...overrides,
  });

/** The organization's model answers from the fixture's recorded plan. */
const answerFrom = (plan: string) => {
  const generate = recordedGenerate(loadRecordedPlan(plan));
  mocks.generateOrganizationAIObject.mockImplementation(generate);
};

const elementsOf = (document: TSurveyImportDraft) => document.blocks.flatMap((block) => block.elements);

beforeEach(() => {
  aiTimeoutEnv.multiplier = 1;
  vi.resetAllMocks();
  vi.mocked(prisma.survey.findMany).mockResolvedValue([]);
  mocks.getExternalUrlsPermission.mockResolvedValue(true);
  mocks.checkImportDraft.mockImplementation(mocks.realCheckImportDraft);
});

export { mocks, aiTimeoutEnv, WORKSPACE_ID, run, answerFrom, elementsOf };
