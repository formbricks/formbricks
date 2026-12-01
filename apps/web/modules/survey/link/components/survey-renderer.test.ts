import type { ReactElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import { toDeliveredCustomCss } from "@/modules/custom-css/lib/delivery";
import { PinScreen } from "@/modules/survey/link/components/pin-screen";
import { SurveyClientWrapper } from "@/modules/survey/link/components/survey-client-wrapper";
import type { TLinkSurvey } from "@/modules/survey/link/lib/data";
import type { TWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { renderSurvey } from "./survey-renderer";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: vi.fn() }));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/constants", () => ({
  APP_RELEASE_VERSION: "test",
  IMPRINT_URL: undefined,
  IS_FORMBRICKS_CLOUD: false,
  IS_RECAPTCHA_CONFIGURED: false,
  PRIVACY_URL: undefined,
  RECAPTCHA_SITE_KEY: undefined,
  TERMS_URL: undefined,
}));
vi.mock("@/modules/survey/link/lib/single-use-link", () => ({
  singleSearchParamValue: (value: unknown) => (typeof value === "string" ? value : undefined),
}));
vi.mock("@/lib/getPublicUrl", () => ({ getPublicDomain: () => "https://surveys.example.com" }));
vi.mock("@/modules/ee/creatives/lib/attribution", () => ({ getCreativeAttribution: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: vi.fn() }));
vi.mock("@/modules/survey/link/components/pin-screen", () => ({ PinScreen: vi.fn() }));
vi.mock("@/modules/survey/link/components/survey-client-wrapper", () => ({ SurveyClientWrapper: vi.fn() }));
vi.mock("@/modules/survey/link/components/survey-completed-message", () => ({
  SurveyCompletedMessage: vi.fn(),
}));
vi.mock("@/modules/survey/link/components/survey-inactive", () => ({ SurveyInactive: vi.fn() }));
vi.mock("@/modules/survey/link/components/verify-email-lazy", () => ({ VerifyEmail: vi.fn() }));
vi.mock("@/modules/survey/link/lib/helper", () => ({ getEmailVerificationDetails: vi.fn() }));
vi.mock("@/modules/custom-css/lib/delivery", () => ({ toDeliveredCustomCss: vi.fn() }));

const stored = (css: string): TCustomCssStored => ({
  light: { source: `/* source */ ${css}`, compiled: `@layer fb { ${css} }` },
  dark: null,
  processorVersion: 1,
});

const workspaceStyling = { allowStyleOverwrite: true, brandColor: { light: "#111111" } };
const surveyStyling = { overwriteThemeStyling: true, brandColor: { light: "#222222" } };

const makeContext = (allowStyleOverwrite: boolean): TWorkspaceContextForLinkSurvey =>
  ({
    workspace: {
      id: "ws1",
      name: "Workspace",
      styling: { ...workspaceStyling, allowStyleOverwrite },
      logo: null,
      linkSurveyBranding: true,
      customHeadScripts: null,
    },
    customCss: stored(".workspace{}"),
    organizationId: "org1",
    organizationBilling: {},
    brandKitImages: { faviconUrl: null, linkPreviewImageUrl: null },
  }) as unknown as TWorkspaceContextForLinkSurvey;

const makeSurvey = (overrides: Partial<TLinkSurvey> = {}): TLinkSurvey =>
  ({
    id: "survey1",
    workspaceId: "ws1",
    type: "link",
    status: "inProgress",
    archivedAt: null,
    languages: [],
    autoSelectLanguage: false,
    pin: null,
    isVerifyEmailEnabled: false,
    recaptcha: null,
    styling: surveyStyling,
    customCss: stored(".survey{}"),
    ...overrides,
  }) as unknown as TLinkSurvey;

const render = async (survey: TLinkSurvey, allowStyleOverwrite: boolean) =>
  (await renderSurvey({
    survey,
    searchParams: {},
    isPreview: false,
    workspaceContext: makeContext(allowStyleOverwrite),
    locale: "en-US",
    acceptedLanguages: [],
  })) as ReactElement<Record<string, unknown>>;

// Pins how the link survey page decides a survey's look (ENG-7659).
describe("renderSurvey: the survey's look", () => {
  beforeEach(() => {
    vi.mocked(toDeliveredCustomCss).mockImplementation(async (value) =>
      value?.light ? { light: value.light.compiled } : undefined
    );
  });

  test("uses the workspace styling and CSS when survey-level styling is not allowed", async () => {
    const element = await render(makeSurvey(), false);

    expect(element.type).toBe(SurveyClientWrapper);
    expect(element.props.styling).toEqual({ ...workspaceStyling, allowStyleOverwrite: false });
    expect(element.props.customCss).toEqual({ workspace: { light: "@layer fb { .workspace{} }" } });
  });

  test("uses the workspace styling when allowed but the survey does not use its own", async () => {
    const element = await render(
      makeSurvey({ styling: { ...surveyStyling, overwriteThemeStyling: false } }),
      true
    );

    expect(element.props.styling).toEqual(workspaceStyling);
    expect(element.props.customCss).toEqual({ workspace: { light: "@layer fb { .workspace{} }" } });
  });

  test("uses the survey styling and both CSS scopes when allowed and the survey uses its own", async () => {
    const element = await render(makeSurvey(), true);

    expect(element.props.styling).toEqual(surveyStyling);
    expect(element.props.customCss).toEqual({
      workspace: { light: "@layer fb { .workspace{} }" },
      survey: { light: "@layer fb { .survey{} }" },
    });
  });

  test("gives a PIN-protected survey the same styling, and its CSS only after the PIN", async () => {
    const element = await render(makeSurvey({ pin: "1234" }), true);

    expect(element.type).toBe(PinScreen);
    expect(element.props.styling).toEqual(surveyStyling);
    expect(element.props.customCss).toBeUndefined();
  });
});
