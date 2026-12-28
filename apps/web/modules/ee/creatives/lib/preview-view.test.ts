import { describe, expect, test } from "vitest";
import { DEFAULT_CREATIVE_STYLE } from "@formbricks/creatives";
import type { TCreativeEditorForm, TPopupForm } from "./editor-form";
import { DEFAULT_POPUP_STYLING } from "./popup";
import { getPopupLook } from "./popup-look";
import { toPopupPreviewView, toPreviewView } from "./preview-view";

const schedule = { startAt: null, endAt: null };
const languages = { defaultLanguage: "en-US", others: [], texts: {}, autoSelectLanguage: null };
const distribution = {
  showOn: "pageView" as const,
  actionClassIds: [],
  conditions: null,
  displayPercentage: null,
  delaySeconds: 0,
};
const theme = {
  customStyles: false,
  backgroundColor: null,
  textColor: null,
  borderColor: null,
  fontWeight: null,
  fontSize: { desktop: null, phone: null },
  paddingX: { desktop: null, phone: null },
  paddingY: { desktop: null, phone: null },
};

const bannerForm = (content: Partial<Extract<TCreativeEditorForm["content"], { type: "banner" }>>) =>
  ({
    name: "Maintenance",
    content: {
      type: "banner",
      message: [{ text: "Down tonight", bold: true }],
      hasButton: true,
      buttonLabel: "Status",
      dismissible: true,
      accessibleName: "",
      ...content,
    },
    destination: { type: "link", url: "https://example.com/status" },
    styling: {
      type: "banner",
      position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
      theme,
    },
    distribution,
    schedule,
    languages,
  }) satisfies TCreativeEditorForm;

// The visitor words the editor passes, in the dashboard's language.
const labels = { siteNotice: "Hinweis der Website", dismiss: "Schließen" };

describe("preview view", () => {
  test("a feedback button shows the label being typed, at its position, in the computed look", () => {
    const form: TCreativeEditorForm = {
      name: "Site feedback",
      content: { type: "feedbackButton", label: "Tell us", icon: "megaphone" },
      destination: { type: "survey", surveyId: null },
      styling: {
        type: "feedbackButton",
        position: { desktop: { edge: "right", offset: 60 }, phone: { edge: "bottom", offset: 90 } },
        theme: { ...theme, borderRadius: null },
      },
      distribution,
      schedule,
      languages,
    };

    expect(toPreviewView("clcreative00000000000001", form, DEFAULT_CREATIVE_STYLE, labels)).toMatchObject({
      id: "clcreative00000000000001",
      type: "feedbackButton",
      label: "Tell us",
      icon: "megaphone",
      position: { desktop: { edge: "right", offset: 60 }, phone: { edge: "bottom", offset: 90 } },
      style: DEFAULT_CREATIVE_STYLE,
    });
  });

  test("a banner shows its text runs and button, named in the visitor words it is given when the author named none", () => {
    expect(
      toPreviewView("clcreative00000000000002", bannerForm({}), DEFAULT_CREATIVE_STYLE, labels)
    ).toMatchObject({
      type: "banner",
      message: [{ text: "Down tonight", bold: true }],
      buttonLabel: "Status",
      dismissible: true,
      accessibleName: "Hinweis der Website",
      dismissLabel: "Schließen",
      position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
    });
  });

  test("a banner with its button switched off shows no button and opens nothing", () => {
    const view = toPreviewView(
      "clcreative00000000000002",
      bannerForm({ hasButton: false, accessibleName: " Service notice " }),
      DEFAULT_CREATIVE_STYLE,
      labels
    );

    expect(view).toMatchObject({ buttonLabel: null, destination: null, accessibleName: "Service notice" });
  });
});

describe("Pop-up preview view", () => {
  const style = getPopupLook({ styling: DEFAULT_POPUP_STYLING, kitStyling: {}, sections: [] }).style;
  const surveyLook = { styling: {}, customCss: null };
  const content: TPopupForm = {
    type: "popup",
    accessibleName: { "en-US": "Offer" },
    sections: [
      {
        id: "s1",
        background: { type: "photo", url: "/storage/w/public/hero.png" },
        contentPosition: "left",
        contentBackground: null,
        items: [
          {
            id: "logo",
            type: "image",
            source: "brandKitLogo",
            url: null,
            width: "small",
            alt: { "en-US": "Acme" },
          },
          { id: "up", type: "image", source: "upload", url: null, width: "full", alt: null },
          { id: "h1", type: "headline", text: { "en-US": "Join", "de-DE": "Mach mit" } },
          { id: "sv", type: "survey", surveyId: "clsurvey0000000000000001" },
        ],
      },
    ],
  };
  const build = (logoUrl: string | null, overlay: "none" | "dark" = "dark") =>
    toPopupPreviewView({
      id: "clpopup",
      content,
      styling: { type: "popup", brandKitId: "clkit", ...DEFAULT_POPUP_STYLING, overlay },
      language: "en-US",
      style,
      surveyLook,
      closeLabel: "Schließen",
      logoUrl,
    });

  test("draws the default language's texts, the kit's logo, and the survey in the look it is given", () => {
    const view = build("https://cdn.example.com/logo.png");

    expect(view.sections[0].items).toEqual([
      {
        id: "logo",
        type: "image",
        url: "https://cdn.example.com/logo.png",
        width: "small",
        alt: "Acme",
        logo: true,
      },
      { id: "h1", type: "headline", text: "Join" },
      { id: "sv", type: "survey" },
    ]);
    expect(view.survey).toEqual({ surveyId: "clsurvey0000000000000001", look: surveyLook });
    expect(view).toMatchObject({
      closeLabel: "Schließen",
      accessibleName: "Offer",
      closeOnClickOutside: true,
    });
    expect(view.destination).toBeNull();
  });

  test("previews localized rich text and gives the button a safe destination", () => {
    const view = toPopupPreviewView({
      id: "preview",
      content: {
        ...content,
        sections: [
          {
            ...content.sections[0],
            items: [
              {
                id: "text",
                type: "text",
                text: { "en-US": [{ text: "Offer" }], "de-DE": [{ text: "Angebot", bold: true }] },
              },
              { id: "button", type: "button", label: { "en-US": "Open", "de-DE": "Öffnen" } },
            ],
          },
        ],
      },
      styling: { type: "popup", brandKitId: "kit", ...DEFAULT_POPUP_STYLING },
      language: "de-DE",
      style,
      surveyLook,
      closeLabel: "Schließen",
      logoUrl: null,
    });

    expect(view.sections[0].items).toEqual([
      { id: "text", type: "text", runs: [{ text: "Angebot", bold: true }] },
      { id: "button", type: "button", label: "Öffnen" },
    ]);
    expect(view.destination).toEqual({ type: "link", url: "about:blank" });
  });

  test("leaves out an Image with nothing to show, and without a backdrop nothing closes on a click outside", () => {
    const view = build(null, "none");

    expect(view.sections[0].items.map(({ id }) => id)).toEqual(["h1", "sv"]);
    expect(view.closeOnClickOutside).toBe(false);
  });
});
