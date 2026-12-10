import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { type TVerifiedLinkSurveyEmailData, sendLinkSurveyToVerifiedEmail } from "./index";

const mocks = vi.hoisted(() => ({ sendEmail: vi.fn(async () => true) }));

vi.mock("@/modules/email/lib/send-email", () => ({ sendEmail: mocks.sendEmail }));
const SURVEY_NAME_LABEL = "Survey name";

vi.mock("@/lingodotdev/server", () => ({
  getTranslate: async () => (key: string) =>
    key === "emails.verification_email_survey_name" ? SURVEY_NAME_LABEL : key,
}));
vi.mock("@/lib/jwt", () => ({ createTokenForLinkSurvey: () => "token" }));
vi.mock("@/lib/organization/service", () => ({ getOrganizationByWorkspaceId: vi.fn() }));

const rateLimit = { organizationId: "organization", actorUserId: "owner", externalRecipient: true };

// The survey's kit email style (ADR 0098), with the organization's respondent-email branding (ADR 0097).
const emailStyle: TResolvedEmailStyle = {
  brandColor: "#cc0000",
  brandTextColor: "#ffffff",
  cardBackgroundColor: "#fafafa",
  cardTextColor: "#111111",
  canvasBackgroundColor: "#e2e8f0",
  canvasTextColor: "#333333",
  logoUrl: "https://cdn.example.com/kit-email-logo.png",
  footerHtml: "<p>AEG Kundenservice</p>",
  fontFamily: "Arial, Helvetica, sans-serif",
  showFormbricksBranding: true,
};

const request: TVerifiedLinkSurveyEmailData = {
  surveyId: "clsurvey00000000000000000",
  email: "respondent@example.com",
  locale: "en-US",
  surveyName: "Customer Satisfaction",
  look: { emailStyle },
};

const sentHtml = async (surveyName: string): Promise<string> => {
  await sendLinkSurveyToVerifiedEmail({ ...request, surveyName }, rateLimit);
  const [args] = mocks.sendEmail.mock.calls.at(-1) as unknown as [{ html: string }];
  return args.html;
};

// The survey name is the survey owner's free text in an email whose recipient a stranger chose (ENG-4043),
// so the rendered email bounds and de-links it rather than trusting the stored value.
describe("sendLinkSurveyToVerifiedEmail survey name", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("shows an ordinary survey name", async () => {
    const html = await sentHtml("Customer Satisfaction");

    expect(html).toContain(SURVEY_NAME_LABEL);
    expect(html).toContain("Customer Satisfaction");
  });

  test("strips links from the survey name and bounds its length", async () => {
    const html = await sentHtml(`Claim now https://spam.example/claim ${"x".repeat(500)}`);

    expect(html).toContain("Claim now");
    expect(html).not.toContain("spam.example");
    expect(html).not.toContain("x".repeat(60));
  });

  test("leaves the survey-name line out when nothing displayable is left", async () => {
    const html = await sentHtml("https://spam.example");

    expect(html).not.toContain(SURVEY_NAME_LABEL);
    expect(html).not.toContain("spam.example");
  });
});

// ENG-7912: the verification email is a respondent email (ADR 0097, 0098).
describe("sendLinkSurveyToVerifiedEmail email style", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const send = async (style: TResolvedEmailStyle): Promise<string> => {
    await sendLinkSurveyToVerifiedEmail({ ...request, look: { emailStyle: style } }, rateLimit);
    const [args] = mocks.sendEmail.mock.calls.at(-1) as unknown as [{ html: string }];
    return args.html;
  };
  const imageSources = (html: string): string[] =>
    [...html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)].map(([, src]) => src);

  test("wears the kit's logo, colors and footer, and has no sign-off", async () => {
    const html = await send(emailStyle);

    expect(imageSources(html)).toEqual(["https://cdn.example.com/kit-email-logo.png"]);
    expect(html).toContain("background-color:#e2e8f0");
    expect(html).toContain("background-color:#cc0000");
    expect(html).toContain("AEG Kundenservice");
    expect(html).toContain("emails.email_template_text_1");
    // "Have a great day! The Formbricks Team"
    expect(html).not.toContain("emails.email_footer_text_1");
    expect(html).not.toContain("emails.email_footer_text_2");
  });

  test("leaves out the Formbricks line when the organization switched it off", async () => {
    const html = await send({ ...emailStyle, showFormbricksBranding: false });

    expect(html).not.toContain("emails.email_template_text_1");
  });

  test("shows no logo, not the Formbricks one, when the kit's resolves to none", async () => {
    expect(imageSources(await send({ ...emailStyle, logoUrl: null }))).toEqual([]);
  });
});

// A kit can keep its survey's verification email in Formbricks' look (ADR 0098 update): as it was before
// email styles, with the kit's email logo in place of the organization's.
describe("sendLinkSurveyToVerifiedEmail in Formbricks' look", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  type TClassicLook = { logoUrl: string | undefined; hideLogo: boolean; showFormbricksBranding: boolean };
  const classic: TClassicLook = {
    logoUrl: "https://cdn.example.com/kit-email-logo.png",
    hideLogo: false,
    showFormbricksBranding: true,
  };
  const send = async (look: TClassicLook): Promise<string> => {
    await sendLinkSurveyToVerifiedEmail({ ...request, look }, rateLimit);
    const [args] = mocks.sendEmail.mock.calls.at(-1) as unknown as [{ html: string }];
    return args.html;
  };
  const imageSources = (html: string): string[] =>
    [...html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)].map(([, src]) => src);

  test("keeps Formbricks' look and its Formbricks Team sign-off, with the kit's email logo", async () => {
    const html = await send(classic);

    expect(imageSources(html)).toEqual(["https://cdn.example.com/kit-email-logo.png"]);
    expect(html).toContain("Jost");
    expect(html).toContain("emails.email_footer_text_2");
    expect(html).toContain("emails.email_template_text_1");
  });

  test("shows the Formbricks logo when the kit gives none of its own, and no logo when it hides it", async () => {
    expect(imageSources(await send({ ...classic, logoUrl: undefined }))).toEqual([
      "https://app.formbricks.com/logo-transparent.png",
    ]);
    expect(imageSources(await send({ ...classic, logoUrl: undefined, hideLogo: true }))).toEqual([]);
  });

  test("leaves out the Formbricks line when the organization switched it off", async () => {
    const html = await send({ ...classic, showFormbricksBranding: false });

    expect(html).not.toContain("emails.email_template_text_1");
    expect(html).toContain("emails.email_footer_text_2");
  });
});
