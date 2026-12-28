import type { TFunction } from "i18next";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { t as mockT } from "@formbricks/email/src/lib/mock-translate";
import type { TSurveyStyling } from "@formbricks/types/surveys/types";
import { getSurvey } from "@/lib/survey/service";
import { getSurveyBrandKitLook } from "@/modules/brand-kits/lib/service";
import { createEmbedSurveyPreviewEmailSurvey } from "@/modules/email/fixtures/embed-survey-preview-email-fixture";
import { getEmailEmbedHtml } from "./email-embed-html";

vi.mock("@/lib/survey/service", () => ({ getSurvey: vi.fn() }));
vi.mock("@/modules/brand-kits/lib/service", () => ({ getSurveyBrandKitLook: vi.fn() }));
vi.mock("@/lingodotdev/server", () => ({
  getTranslate: () => Promise.resolve(mockT as unknown as TFunction),
}));
vi.mock("@/lib/getPublicUrl", () => ({ getPublicDomain: () => "https://surveys.example.com" }));

/** ENG-7665: the survey embed email takes its look from the survey's brand kit, through the resolver. */
describe("getEmailEmbedHtml", () => {
  const KIT_CARD = "#a1b2c3";
  const SURVEY_CARD = "#d4e5f6";

  const mockSurveyOnKit = (kitStyling: Record<string, unknown>, surveyStyling: TSurveyStyling | null) => {
    vi.mocked(getSurvey).mockResolvedValue({
      ...createEmbedSurveyPreviewEmailSurvey(),
      styling: surveyStyling,
    });
    vi.mocked(getSurveyBrandKitLook).mockResolvedValue({
      id: "kit-aeg",
      styling: { cardBackgroundColor: { light: KIT_CARD }, ...kitStyling },
      logo: null,
    } as never);
  };

  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("shows the survey's kit", async () => {
    mockSurveyOnKit({ allowStyleOverwrite: true }, null);

    const { html } = await getEmailEmbedHtml({ surveyId: "survey-1", locale: "en-US", linkId: "survey-1" });

    expect(html).toContain(KIT_CARD);
  });

  test("a locked kit wins over the survey's own styling", async () => {
    mockSurveyOnKit(
      { allowStyleOverwrite: false },
      { overwriteThemeStyling: true, cardBackgroundColor: { light: SURVEY_CARD } }
    );

    const { html } = await getEmailEmbedHtml({ surveyId: "survey-1", locale: "en-US", linkId: "survey-1" });

    expect(html).toContain(KIT_CARD);
    expect(html).not.toContain(SURVEY_CARD);
  });

  test("survey-level styling applies while the kit allows it", async () => {
    mockSurveyOnKit(
      { allowStyleOverwrite: true },
      { overwriteThemeStyling: true, cardBackgroundColor: { light: SURVEY_CARD } }
    );

    const { html } = await getEmailEmbedHtml({ surveyId: "survey-1", locale: "en-US", linkId: "survey-1" });

    expect(html).toContain(SURVEY_CARD);
    expect(html).not.toContain(KIT_CARD);
  });
});
