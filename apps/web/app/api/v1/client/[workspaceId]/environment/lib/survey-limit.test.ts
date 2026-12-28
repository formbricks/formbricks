import { afterEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getWorkspaceStateData } from "./data";

/**
 * ENG-7865: the endpoint sends the newest live app surveys up to `SDK_SURVEY_LIMIT`. The real query is
 * built; only the database and what the payload is resolved through are stubbed.
 */

// The limit at its default, whatever the runner's environment says, unless a test sets it.
const sdkSurveyLimit = vi.hoisted(() => ({ value: 30 }));

vi.mock("server-only", () => ({}));
vi.mock("@/lingodotdev/language", () => ({ getLocale: vi.fn() }));
vi.mock("@formbricks/database", () => ({
  prisma: {
    workspace: { findUnique: vi.fn() },
    survey: { findMany: vi.fn() },
    creative: { findMany: vi.fn(() => Promise.resolve([])) },
    segment: { findMany: vi.fn() },
  },
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/cache", () => ({ cache: { withCache: (fn: () => Promise<unknown>) => fn() } }));
vi.mock("@/lib/constants", () => ({
  get SDK_SURVEY_LIMIT() {
    return sdkSurveyLimit.value;
  },
}));
vi.mock("@/lib/getPublicUrl", () => ({ getPublicDomain: () => "https://surveys.example.com" }));
vi.mock("@/lib/utils/validate", () => ({ validateInputs: vi.fn() }));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectory: vi.fn(() => Promise.resolve({ id: "directory-1", matchingKey: "email" })),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsCreativesEnabled: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("@/modules/storage/utils", () => ({ resolveStorageUrlsInObject: vi.fn((value: unknown) => value) }));
vi.mock("@/modules/survey/lib/utils", () => ({ transformPrismaSurvey: vi.fn((survey: unknown) => survey) }));
vi.mock("@/modules/survey/link/lib/respondent-custom-css", () => ({
  resolveRespondentCustomCss: vi.fn(() => Promise.resolve({ surveys: new Map(), kits: new Map() })),
}));

const workspaceId = "cjld2cjxh0000qzrmn831i7rn";

/** The `take` the workspace query asked for on its live app surveys. */
const loadAndReadSurveyLimit = async () => {
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
    id: workspaceId,
    appSetupCompleted: true,
    recontactDays: 30,
    clickOutsideClose: true,
    overlay: "none",
    placement: "bottomRight",
    organization: { inAppSurveyBranding: true },
    defaultBrandKit: { styling: { allowStyleOverwrite: false }, customCss: null },
    actionClasses: [],
    surveys: [],
    creatives: [],
  } as never);

  await getWorkspaceStateData(workspaceId);

  const [{ select }] = vi.mocked(prisma.workspace.findUnique).mock.calls[0] as [
    { select: { surveys: { take: number } } },
  ];
  return select.surveys.take;
};

describe("live app survey limit (ENG-7865)", () => {
  afterEach(() => {
    sdkSurveyLimit.value = 30;
    vi.clearAllMocks();
  });

  test("asks for the 30 newest live app surveys at the default SDK_SURVEY_LIMIT", async () => {
    expect(await loadAndReadSurveyLimit()).toBe(30);
  });

  test("asks for as many live app surveys as a raised SDK_SURVEY_LIMIT allows", async () => {
    sdkSurveyLimit.value = 100;

    expect(await loadAndReadSurveyLimit()).toBe(100);
  });
});
