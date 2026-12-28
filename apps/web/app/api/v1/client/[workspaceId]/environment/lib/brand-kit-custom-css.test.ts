import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import { getWorkspaceState } from "./environmentState";

/**
 * Each app survey renders its own brand kit's Custom CSS (ADR-0067, ENG-7663), not the Workspace default
 * kit's. The real environment-state assembly runs; only the database, cache and delivery are stubbed.
 */

vi.mock("server-only", () => ({}));
vi.mock("@/lingodotdev/language", () => ({ getLocale: vi.fn() }));
vi.mock("@formbricks/database", () => ({
  prisma: {
    workspace: { findUnique: vi.fn(), update: vi.fn() },
    segment: { findMany: vi.fn() },
    creative: { findMany: vi.fn(() => Promise.resolve([])) },
  },
}));
vi.mock("@formbricks/logger", () => ({ logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/cache", () => ({
  cache: {
    get: vi.fn(() => Promise.resolve({ ok: true, data: null })),
    set: vi.fn(() => Promise.resolve({ ok: true })),
    withCache: vi.fn((fn: () => Promise<unknown>) => fn()),
  },
}));
vi.mock("@/lib/constants", () => ({
  IS_RECAPTCHA_CONFIGURED: false,
  POSTHOG_KEY: undefined,
  SDK_SURVEY_LIMIT: 30,
}));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@/lib/utils/helper", () => ({ getOrganizationIdFromWorkspaceId: vi.fn() }));
vi.mock("@/lib/utils/validate", () => ({ validateInputs: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsCreativesEnabled: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("@/modules/storage/utils", () => ({ resolveStorageUrlsInObject: vi.fn((value: unknown) => value) }));
vi.mock("@/modules/survey/lib/utils", () => ({ transformPrismaSurvey: vi.fn((survey: unknown) => survey) }));
// Stored output at the current processor version is delivered as stored.
vi.mock("@/modules/custom-css/lib/delivery", () => ({
  toDeliveredCustomCss: vi.fn((stored: TCustomCssStored | null) =>
    Promise.resolve(
      stored
        ? {
            ...(stored.light ? { light: stored.light.compiled } : {}),
            ...(stored.dark ? { dark: stored.dark.compiled } : {}),
          }
        : undefined
    )
  ),
}));

const css = (name: string, withDark = false): TCustomCssStored => ({
  light: { source: `/* SOURCE ${name} */`, compiled: `@layer x{/*${name}*/}` },
  dark: withDark
    ? { source: `/* SOURCE ${name}-dark */`, compiled: `@layer x-dark{/*${name}-dark*/}` }
    : null,
  processorVersion: 1,
});

const defaultKit = {
  id: "kit-default",
  styling: { allowStyleOverwrite: true },
  customCss: css("default-kit"),
};
const otherKit = {
  id: "kit-other",
  styling: { allowStyleOverwrite: true },
  customCss: css("other-kit", true),
};
const plainKit = { id: "kit-plain", styling: { allowStyleOverwrite: true }, customCss: null };
// A locked kit: "Allow survey-level styling" off, here left unset as on a kit that never turned it on.
const lockedKit = { id: "kit-locked", styling: {}, customCss: css("locked-kit") };

const survey = (id: string, brandKit: unknown) => ({
  id,
  type: "app",
  status: "inProgress",
  welcomeCard: { enabled: false },
  questions: [],
  blocks: [],
  showLanguageSwitch: false,
  languages: [],
  endings: [],
  autoClose: null,
  // "Use custom styling for this survey" on, so the survey's own CSS applies unless its kit is locked.
  styling: { overwriteThemeStyling: true },
  recaptcha: { enabled: false },
  segment: null,
  recontactDays: null,
  displayLimit: null,
  displayOption: "displayOnce",
  embeddedDataLinks: [],
  isBackButtonHidden: false,
  isAutoProgressingEnabled: false,
  triggers: [],
  displayPercentage: null,
  delay: 0,
  workspaceOverwrites: null,
  customCss: css(`${id}-own`),
  brandKit,
});

const loadState = async () => {
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
    id: "clworkspace000000000000001",
    organizationId: "org-1",
    legacyEnvironmentId: null,
    appSetupCompleted: true,
    recontactDays: 0,
    clickOutsideClose: true,
    overlay: "none",
    overlayColor: null,
    overlayOpacity: null,
    placement: "bottomRight",
    organization: { inAppSurveyBranding: true },
    defaultBrandKitId: defaultKit.id,
    defaultBrandKit: defaultKit,
    actionClasses: [],
    surveys: [
      survey("on-default", defaultKit),
      survey("on-other", otherKit),
      survey("on-plain", plainKit),
      survey("on-locked", lockedKit),
    ],
    creatives: [],
  } as never);
  const { data } = await getWorkspaceState("clworkspace000000000000001");
  return { data, byId: Object.fromEntries(data.surveys.map((s) => [s.id, s])) };
};

describe("brand kit Custom CSS in the environment state", () => {
  test("a survey on another kit carries that kit's CSS, light and dark, instead of the default kit's", async () => {
    const { data, byId } = await loadState();

    // The workspace-level CSS stays the Workspace default kit's, for SDKs that read only that.
    expect(data.workspace.customCss).toEqual({ light: "@layer x{/*default-kit*/}" });
    expect(byId["on-other"].brandKitCustomCss).toEqual({
      light: "@layer x{/*other-kit*/}",
      dark: "@layer x-dark{/*other-kit-dark*/}",
    });
    expect(byId["on-other"].customCss).toEqual({ light: "@layer x{/*on-other-own*/}" });
  });

  test("a survey on a kit without CSS says so, so the SDK does not fall back to the default kit's", async () => {
    const { byId } = await loadState();

    expect(byId["on-plain"].brandKitCustomCss).toBeNull();
  });

  test("a survey on the Workspace default kit carries no copy of its CSS", async () => {
    const { data, byId } = await loadState();

    expect(byId["on-default"]).not.toHaveProperty("brandKitCustomCss");
    expect(byId["on-default"].customCss).toEqual({ light: "@layer x{/*on-default-own*/}" });
    const body = JSON.stringify(data);
    expect(body.split("/*default-kit*/").length - 1).toBe(1);
    expect(body).not.toContain("SOURCE");
  });

  test("a locked kit drops the survey's own CSS and keeps the kit's", async () => {
    const { byId } = await loadState();

    expect(byId["on-locked"]).not.toHaveProperty("customCss");
    expect(byId["on-locked"].brandKitCustomCss).toEqual({ light: "@layer x{/*locked-kit*/}" });
  });
});
