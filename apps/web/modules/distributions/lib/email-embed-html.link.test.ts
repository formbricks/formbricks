import type { TFunction } from "i18next";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { t as mockT } from "@formbricks/email/src/lib/mock-translate";
import { getSurvey } from "@/lib/survey/service";
import { getSurveyBrandKitLook } from "@/modules/brand-kits/lib/service";
import {
  EMBED_SURVEY_PREVIEW_CHOICE_IDS,
  EMBED_SURVEY_PREVIEW_QUESTION_ID,
  EMBED_SURVEY_PREVIEW_SURVEY_ID,
  createEmbedSurveyPreviewEmailSurvey,
} from "@/modules/email/fixtures/embed-survey-preview-email-fixture";
import { getEmailEmbedHtml } from "./email-embed-html";

vi.mock("@/lib/survey/service", () => ({ getSurvey: vi.fn() }));
vi.mock("@/modules/brand-kits/lib/service", () => ({ getSurveyBrandKitLook: vi.fn() }));
vi.mock("@/lingodotdev/server", () => ({
  getTranslate: () => Promise.resolve(mockT as unknown as TFunction),
}));
vi.mock("@/lib/getPublicUrl", () => ({ getPublicDomain: () => "https://surveys.example.com" }));

const DISTRIBUTION_ID = "cldistribution00000000001";

/** The survey links in the email's HTML, with the entities the renderer writes decoded. */
const hrefs = (html: string) =>
  [...html.matchAll(/href="([^"]+)"/g)]
    .map(([, href]) => href.replaceAll("&amp;", "&"))
    .filter((href) => href.startsWith("https://surveys.example.com/"));

describe("getEmailEmbedHtml", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSurvey).mockResolvedValue(createEmbedSurveyPreviewEmailSurvey());
    vi.mocked(getSurveyBrandKitLook).mockResolvedValue({ id: "kit-1", styling: {}, logo: null } as never);
  });

  test("the code to paste links each answer to the distribution's own link, with the answer prefilled", async () => {
    const { code } = await getEmailEmbedHtml({
      surveyId: EMBED_SURVEY_PREVIEW_SURVEY_ID,
      locale: "en-US",
      linkId: DISTRIBUTION_ID,
    });

    expect(hrefs(code)).toContain(
      `https://surveys.example.com/s/${DISTRIBUTION_ID}?${EMBED_SURVEY_PREVIEW_QUESTION_ID}=${EMBED_SURVEY_PREVIEW_CHOICE_IDS.apples}&skipPrefilled=true`
    );
    expect(
      hrefs(code).every((href) => href.startsWith(`https://surveys.example.com/s/${DISTRIBUTION_ID}`))
    ).toBe(true);
    // A pasted email collects real responses: nothing in it opens the survey's preview.
    expect(code).not.toContain("preview=true");
  });

  test("the preview opens the same link in preview mode, so trying it stores no response", async () => {
    const { html } = await getEmailEmbedHtml({
      surveyId: EMBED_SURVEY_PREVIEW_SURVEY_ID,
      locale: "en-US",
      linkId: DISTRIBUTION_ID,
    });

    const links = hrefs(html);
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((href) => new URL(href).searchParams.get("preview") === "true")).toBe(true);
    expect(links.every((href) => new URL(href).pathname === `/s/${DISTRIBUTION_ID}`)).toBe(true);
  });
});
