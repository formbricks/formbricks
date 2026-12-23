import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { getContrastRatio } from "@/lib/utils/colors";
import type { TBrandKitEmail, TBrandKitEmailDraft } from "../email-style";
import { getInheritedEmailColors, renderBrandKitPreviewEmail } from "./email-preview";

vi.mock("server-only", () => ({}));
vi.mock("@/lingodotdev/server", () => ({
  getTranslate: vi.fn(() => Promise.resolve((key: string) => key)),
}));
vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrl: (url: string | null | undefined) =>
    url?.startsWith("/storage/") ? `https://files.example.com${url}` : (url ?? ""),
}));

const NO_EMAIL_STYLE: TBrandKitEmail = {
  logo: null,
  brand: null,
  brandText: null,
  cardBackground: null,
  cardText: null,
  canvasBackground: null,
  canvasText: null,
  footer: null,
  font: null,
};

const surveyStyle: TWorkspaceStyling = {
  allowStyleOverwrite: true,
  brandColor: { light: "#0f766e" },
  buttonTextColor: { light: "#ffffff" },
  cardBackgroundColor: { light: "#f0fdfa" },
  elementHeadlineColor: { light: "#134e4a" },
  background: { bgType: "color", bg: "#ccfbf1", brightness: 100 },
  footerLinkColor: { light: "#115e59" },
};

const draft = (email: Partial<TBrandKitEmail> = {}): TBrandKitEmailDraft => ({
  styling: surveyStyle,
  logo: { url: "/storage/ws1/public/kit-logo.png" },
  email: { ...NO_EMAIL_STYLE, ...email },
});

/** The sample button: the table cell around the one link whose text is the button label (ENG-7920). */
const sampleButton = (html: string) =>
  html.match(/<td\b[^>]*>(?:(?!<\/td>).)*emails\.brand_kit_preview_email_button(?:(?!<\/td>).)*<\/td>/s)?.[0];

/** The fill of the sample button's link, and the color of its label. */
const buttonColors = (html: string) => {
  const button = sampleButton(html) ?? "";
  return {
    fill: button.match(/<a\b[^>]*style="[^"]*background-color:(#[\da-f]{6})/i)?.[1],
    text: button.match(/<a\b[^>]*style="(?:[^"]*;)?color:(#[\da-f]{6})/i)?.[1],
  };
};

describe("renderBrandKitPreviewEmail", () => {
  beforeEach(() => vi.clearAllMocks());

  test("renders the unsaved draft: the sample button in the draft's Brand, and its footer text", async () => {
    const { subject, html } = await renderBrandKitPreviewEmail({
      draft: draft({
        brand: "#7c3aed",
        canvasText: "#1e1b4b",
        footer: '<p>Acme Inc. <a href="https://acme.com">Imprint</a></p>',
      }),
      showFormbricksBranding: true,
    });

    expect(subject).toBe("emails.brand_kit_preview_email_subject");
    expect(buttonColors(html)).toEqual({ fill: "#7c3aed", text: "#ffffff" });
    expect(html).toContain("Acme Inc.");
    // The footer sits on the canvas: its link wears Canvas text, underlined.
    expect(html).toMatch(
      /<a [^>]*href="https:\/\/acme\.com"[^>]*style="color:#1e1b4b;text-decoration:underline"/
    );
  });

  test("follows the survey style for every field the draft leaves unset", async () => {
    const { html } = await renderBrandKitPreviewEmail({ draft: draft(), showFormbricksBranding: true });

    expect(buttonColors(html)).toEqual({ fill: "#0f766e", text: "#ffffff" });
    expect(html).toContain("https://files.example.com/storage/ws1/public/kit-logo.png");
  });

  test("cleans the draft footer as a save would store it", async () => {
    const { html } = await renderBrandKitPreviewEmail({
      draft: draft({ footer: "<p>Hello</p><ul><li>item</li></ul><script>alert(1)</script><h1>Big</h1>" }),
      showFormbricksBranding: true,
    });

    expect(html).toContain("Hello");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<li");
    expect(html).not.toContain("<h1");
  });

  test("prints the Formbricks line only while the organization shows it", async () => {
    const shown = await renderBrandKitPreviewEmail({ draft: draft(), showFormbricksBranding: true });
    const hidden = await renderBrandKitPreviewEmail({ draft: draft(), showFormbricksBranding: false });

    expect(shown.html).toContain("emails.email_template_text_1");
    expect(hidden.html).not.toContain("emails.email_template_text_1");
  });
});

describe("getInheritedEmailColors", () => {
  test("names the survey style's colors while the draft sets none", () => {
    expect(getInheritedEmailColors(draft())).toEqual({
      brand: "#0f766e",
      brandText: "#ffffff",
      cardBackground: "#f0fdfa",
      cardText: "#134e4a",
      canvasBackground: "#ccfbf1",
      canvasText: "#115e59",
    });
  });

  test("names the survey's value for a field the draft sets, not the draft's own", () => {
    const inherited = getInheritedEmailColors(
      draft({ brand: "#7c3aed", cardBackground: "#111111", canvasBackground: "#000000" })
    );

    expect(inherited.brand).toBe("#0f766e");
    expect(inherited.cardBackground).toBe("#f0fdfa");
    expect(inherited.canvasBackground).toBe("#ccfbf1");
  });

  test("names the text color the email would take on the draft's own backgrounds", () => {
    // The survey's dark card text doesn't read on a black card the owner set for emails.
    const inherited = getInheritedEmailColors(
      draft({ cardBackground: "#000000", cardText: "#ff0000", brand: "#fde047" })
    );

    expect(getContrastRatio(inherited.cardText, "#000000")).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(inherited.brandText, "#fde047")).toBeGreaterThanOrEqual(4.5);
  });
});
