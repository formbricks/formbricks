import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { createSurvey, getSurveyWithCustomCss } from "@/lib/survey/service";
import { resolveSurveyCreationFacts } from "@/lib/survey/visibility/creation";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { ZV3CreateSurveyBody } from "../schemas";
import { resolveV3ContactsEntitlement } from "../targeting";

vi.mock("server-only", () => ({}));

// ENG-3641: the processor contract and the plan gate; the save rules between them run for real.
vi.mock("@/modules/custom-css/processor", () => ({
  CUSTOM_CSS_PROCESSOR_VERSION: 3,
  processCustomCss: vi.fn(),
  normalizeCustomCssInput: (input: { light: string | null; dark: string | null } | null | undefined) => {
    const light = input?.light?.trim() ? input.light : null;
    const dark = input?.dark?.trim() ? input.dark : null;
    return light === null && dark === null ? null : { light, dark };
  },
}));
vi.mock("@/modules/custom-css/lib/access");
vi.mock("@/lib/cache", () => ({ cache: { del: vi.fn() } }));
vi.mock("@/modules/brand-kits/lib/authorization", () => ({ assertCanUseBrandKit: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));

vi.mock("@formbricks/database", () => ({
  prisma: {
    language: {
      upsert: vi.fn(),
    },
    embeddedData: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/survey/service", () => ({
  createSurvey: vi.fn(),
  getSurveyWithCustomCss: vi.fn(),
}));

// ENG-6870: the targeting actor, resolved without the authorization backend.
vi.mock("@/lib/survey/visibility/actor-context", () => ({
  resolveSurveyActorContext: vi.fn((actor: { type: string; id: string }) =>
    Promise.resolve(
      actor.type === "apiKey"
        ? { enforced: true, kind: "apiKey" }
        : { enforced: true, isOrganizationAdmin: false, kind: "user", userId: actor.id }
    )
  ),
}));
vi.mock("@/lib/survey/visibility/limit", () => ({
  WorkspaceSurveyLimitError: class extends Error {},
  assertWorkspaceSurveyLimit: vi.fn(),
}));

vi.mock("@/lib/survey/visibility/creation", () => ({
  resolveSurveyCreationFacts: vi.fn(),
}));

vi.mock("@/lib/actionClass/service", () => ({
  getActionClasses: vi.fn(),
}));

vi.mock("../targeting", () => ({
  resolveV3ContactsEntitlement: vi.fn(),
  assertV3SurveyTargetingFilterReferences: vi.fn(),
  V3_CONTACTS_NOT_ENABLED_MESSAGE: "Contact targeting is not enabled.",
}));

vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: vi.fn(),
}));

vi.mock("@/modules/survey/lib/permission", () => ({
  getExternalUrlsPermission: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    withContext: vi.fn(() => ({
      error: vi.fn(),
      warn: vi.fn(),
    })),
  },
}));

export const workspaceId = "clxx1234567890123456789012";

export const rawCreateBody = {
  workspaceId,
  name: "Product Feedback",
  defaultLanguage: "en-US",
  languages: [{ code: "de-DE", enabled: true }],
  metadata: {
    cx_operation: "enterprise_onboarding",
    title: { "en-US": "Product Feedback", "de-DE": "Produktfeedback" },
  },
  blocks: [
    {
      id: "clbk1234567890123456789012",
      name: "Main Block",
      elements: [
        {
          id: "satisfaction",
          type: "openText",
          headline: {
            "en-US": "What should we improve?",
            "de-DE": "Was sollen wir verbessern?",
          },
          required: true,
        },
      ],
    },
  ],
};

export const createBody = ZV3CreateSurveyBody.parse(rawCreateBody);

export const createdSurvey = {
  id: "clsv1234567890123456789012",
  workspaceId,
  createdAt: new Date("2026-04-21T10:00:00.000Z"),
  updatedAt: new Date("2026-04-21T10:00:00.000Z"),
  name: "Product Feedback",
  type: "link",
  status: "draft",
  metadata: {},
  languages: [],
  questions: [],
  welcomeCard: { enabled: false },
  blocks: createBody.blocks,
  endings: [],
  hiddenFields: { enabled: false },
  variables: [],
} as unknown as TSurvey;

export type TLanguageUpsertArgs = Parameters<typeof prisma.language.upsert>[0];
export type TLanguageUpsertReturn = ReturnType<typeof prisma.language.upsert>;

export const WORKSPACE_FACTS = { ownerId: null, visibility: "workspace" } as const;

export const resetCreateMocks = () => {
  vi.resetAllMocks();
  vi.mocked(prisma.language.upsert).mockImplementation((args: TLanguageUpsertArgs): TLanguageUpsertReturn => {
    const workspaceIdCode = args.where.workspaceId_code;
    if (!workspaceIdCode) {
      throw new Error("Expected workspaceId_code upsert selector");
    }

    return Promise.resolve({
      id: `cllang${workspaceIdCode.code.toLowerCase().replaceAll("-", "")}`,
      code: workspaceIdCode.code,
      alias: null,
      workspaceId: workspaceIdCode.workspaceId,
      createdAt: new Date("2026-04-21T10:00:00.000Z"),
      updatedAt: new Date("2026-04-21T10:00:00.000Z"),
    }) as TLanguageUpsertReturn;
  });
  vi.mocked(createSurvey).mockResolvedValue(createdSurvey);
  vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
    id: "org_1",
    name: "Organization",
    createdAt: new Date(),
    updatedAt: new Date(),
    billing: {
      limits: { monthly: { responses: 1000 }, workspaces: 1 },
      stripeCustomerId: null,
      usageCycleAnchor: null,
    },
    isAISmartToolsEnabled: false,
    whitelabel: undefined,
  });
  vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
  vi.mocked(getActionClasses).mockResolvedValue([]);
  vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
    resolvedOrganizationId: "org_1",
    isContactsEnabled: true,
  });
  vi.mocked(getSurveyWithCustomCss).mockResolvedValue(createdSurvey);
  vi.mocked(resolveSurveyCreationFacts).mockResolvedValue(WORKSPACE_FACTS);
};
