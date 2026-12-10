import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TBrandKitEmailSource } from "./email-source";
import { getSurveyEmailStyle } from "./survey-email-style";

const mocks = vi.hoisted(() => ({
  getSurveyBrandKitEmailSource: vi.fn(),
  getShowFormbricksBrandingInRespondentEmails: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("./email-source", () => ({ getSurveyBrandKitEmailSource: mocks.getSurveyBrandKitEmailSource }));
vi.mock("./respondent-email-branding", () => ({
  getShowFormbricksBrandingInRespondentEmails: mocks.getShowFormbricksBrandingInRespondentEmails,
}));
vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrl: (url: string | null | undefined) =>
    url?.startsWith("/storage/") ? `https://files.example.com${url}` : (url ?? ""),
}));

const styling: TWorkspaceStyling = { allowStyleOverwrite: true, brandColor: { light: "#0f766e" } };

const kit = (email: Partial<TBrandKitEmailSource["email"]> = {}): TBrandKitEmailSource => ({
  id: "kit1",
  styling,
  logo: { url: "/storage/ws1/public/kit-logo--fid--a.png" },
  email: {
    logo: null,
    brand: "#cc0000",
    brandText: null,
    cardBackground: null,
    cardText: null,
    canvasBackground: null,
    canvasText: null,
    footer: null,
    font: null,
    styleSurveyEmails: null,
    ...email,
  },
});

/** Kits that existed before email styles were stored keep their survey emails in Formbricks' look. */
const classicKit = (email: Partial<TBrandKitEmailSource["email"]> = {}) =>
  kit({ styleSurveyEmails: false, ...email });

describe("getSurveyEmailStyle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getShowFormbricksBrandingInRespondentEmails.mockResolvedValue(true);
  });

  test("reads the survey's kit and the organization's branding switch", async () => {
    mocks.getSurveyBrandKitEmailSource.mockResolvedValue(kit());

    await getSurveyEmailStyle("survey1", "org1");

    expect(mocks.getSurveyBrandKitEmailSource).toHaveBeenCalledWith("survey1");
    expect(mocks.getShowFormbricksBrandingInRespondentEmails).toHaveBeenCalledWith("org1");
  });

  test.each([
    ["unset", null],
    ["on", true],
  ])("is the kit's email style while its survey-email switch is %s", async (_label, styleSurveyEmails) => {
    mocks.getSurveyBrandKitEmailSource.mockResolvedValue(kit({ styleSurveyEmails }));

    const look = await getSurveyEmailStyle("survey1", "org1");

    expect(look.emailStyle).toEqual(
      expect.objectContaining({ brandColor: "#cc0000", showFormbricksBranding: true })
    );
  });

  test("sends in Formbricks' look, without a style, when the kit switched it off for survey emails", async () => {
    mocks.getSurveyBrandKitEmailSource.mockResolvedValue(classicKit());

    const look = await getSurveyEmailStyle("survey1", "org1");

    expect(look.emailStyle).toBeUndefined();
  });

  test("in Formbricks' look, shows the kit's own email logo, as an absolute URL", async () => {
    mocks.getSurveyBrandKitEmailSource.mockResolvedValue(
      classicKit({ logo: { type: "custom", url: "/storage/ws1/public/email-logo--fid--b.png" } })
    );

    expect(await getSurveyEmailStyle("survey1", "org1")).toEqual({
      logoUrl: "https://files.example.com/storage/ws1/public/email-logo--fid--b.png",
      hideLogo: false,
      showFormbricksBranding: true,
    });
  });

  test("in Formbricks' look, shows no logo when the kit's email logo is none", async () => {
    mocks.getSurveyBrandKitEmailSource.mockResolvedValue(classicKit({ logo: { type: "none" } }));

    expect(await getSurveyEmailStyle("survey1", "org1")).toEqual({
      logoUrl: undefined,
      hideLogo: true,
      showFormbricksBranding: true,
    });
  });

  test("in Formbricks' look, shows the Formbricks logo when the email logo follows a survey logo the kit doesn't show", async () => {
    mocks.getSurveyBrandKitEmailSource.mockResolvedValue({
      ...classicKit({ logo: { type: "survey" } }),
      logo: null,
    });

    expect(await getSurveyEmailStyle("survey1", "org1")).toEqual({
      logoUrl: undefined,
      hideLogo: false,
      showFormbricksBranding: true,
    });
  });

  test("in Formbricks' look, keeps the Formbricks logo even when the kit shows a survey logo", async () => {
    // Before email styles these emails never showed a survey logo, so the classic look doesn't either.
    mocks.getSurveyBrandKitEmailSource.mockResolvedValue(classicKit());

    expect(await getSurveyEmailStyle("survey1", "org1")).toEqual({
      logoUrl: undefined,
      hideLogo: false,
      showFormbricksBranding: true,
    });
  });

  test("in Formbricks' look, still hides the Formbricks line when the organization switched it off", async () => {
    mocks.getSurveyBrandKitEmailSource.mockResolvedValue(classicKit());
    mocks.getShowFormbricksBrandingInRespondentEmails.mockResolvedValue(false);

    expect(await getSurveyEmailStyle("survey1", "org1")).toEqual(
      expect.objectContaining({ showFormbricksBranding: false })
    );
  });
});
