import { describe, expect, test } from "vitest";
import { zCreateCreativeRequest } from "@formbricks/api-v3-schemas";
import {
  type TCreativeEditorForm,
  buildCreativePatch,
  buildNewCreativeRequest,
  toCreativeEditorForm,
} from "./editor-form";
import { banner, bannerContent, base, parseEditable } from "./editor-form.fixtures";
import { makeDefaultLanguage, removeCreativeLanguage } from "./languages-form";
import type { TPopupContent } from "./popup";

/** The editor form of a Pop-up, and of a banner that opens one. */

describe("new Pop-up", () => {
  test("a Pop-up starts as the server's: one empty Section, the Workspace default kit, its default look", () => {
    const body = buildNewCreativeRequest({
      workspaceId: "clworkspace0000000000001",
      type: "popup",
      name: "Untitled creative",
      label: "Feedback",
      defaultLanguage: "en-US",
    });

    expect(body).toEqual({
      workspaceId: "clworkspace0000000000001",
      name: "Untitled creative",
      type: "popup",
      defaultLanguage: "en-US",
    });
    expect(zCreateCreativeRequest.safeParse(body).success).toBe(true);
  });
});

describe("a banner that opens a Pop-up", () => {
  const opener = parseEditable({
    ...banner,
    destination: {
      type: "popup",
      popupId: "clpopup00000000000000001",
      popupName: "Beta pop-up",
      popupDisplayStatus: "active",
    },
  });

  test("keeps the Pop-up Destination in the form and sends it back unchanged on save", () => {
    const form = toCreativeEditorForm(opener);

    expect(form.destination).toEqual({ type: "popup", popupId: "clpopup00000000000000001" });
    expect(buildCreativePatch(form, opener, "save").destination).toEqual({
      type: "popup",
      popupId: "clpopup00000000000000001",
    });
  });

  test("sends a newly picked Pop-up, and no Destination while none is picked", () => {
    const form = toCreativeEditorForm(banner);
    const opening = (popupId: string | null): TCreativeEditorForm => ({
      ...form,
      content: { ...bannerContent(form), hasButton: true },
      destination: { type: "popup", popupId },
    });

    expect(buildCreativePatch(opening("clpopup00000000000000002"), banner, "save").destination).toEqual({
      type: "popup",
      popupId: "clpopup00000000000000002",
    });
    expect(buildCreativePatch(opening(null), banner, "save").destination).toBeNull();
  });
});

const POPUP_STYLING = {
  brandKitId: "clbrandkit00000000000001",
  width: 480,
  overlay: "dark",
  overlayColor: null,
  overlayOpacity: null,
  closeOnClickOutside: true,
  theme: {
    customStyles: false,
    backgroundColor: null,
    textColor: null,
    borderColor: null,
    borderRadius: null,
    padding: { desktop: null, phone: null },
  },
};

const popupResource = (content: unknown, extra: Record<string, unknown> = {}) =>
  parseEditable({
    ...base,
    type: "popup",
    content,
    styling: POPUP_STYLING,
    destination: null,
    distribution: { ...base.distribution, delaySeconds: 5 },
    ...extra,
  });

describe("Pop-up form", () => {
  const heldSurveyId = "clsurvey0000000000000001";
  const withSurvey = popupResource({
    accessibleName: null,
    sections: [
      {
        id: "s1",
        background: { type: "photo", url: "/storage/clworkspace0000000000001/public/hero.png" },
        contentPosition: "left",
        contentBackground: { light: "#ffffff", dark: null },
        items: [
          { id: "h1", type: "headline", text: { "en-US": "Join", "de-DE": "Mach mit" } },
          { id: "sv1", type: "survey", surveyId: heldSurveyId },
        ],
      },
    ],
  });

  test("holds the content as the API has it, the kit in its styling and the delay in its settings", () => {
    const form = toCreativeEditorForm(withSurvey);

    expect(form.content).toEqual({ type: "popup", ...withSurvey.content });
    expect(form.styling).toEqual({ type: "popup", ...POPUP_STYLING });
    expect(form.distribution.delaySeconds).toBe(5);
  });

  test("sends back what it loaded: the survey in its Survey item, the kit in styling, the delay, no Destination", () => {
    const body = buildCreativePatch(toCreativeEditorForm(withSurvey), withSurvey, "save");

    expect(body.content).toEqual(withSurvey.content);
    expect(body.styling).toEqual(POPUP_STYLING);
    expect(body.destination).toBeNull();
    expect(body.distribution).toMatchObject({ showOn: "pageView", delaySeconds: 5 });
  });

  test("a Pop-up with a Button sends the Destination its Button opens; one without sends none", () => {
    const withButton = popupResource(
      {
        accessibleName: null,
        sections: [
          {
            id: "s1",
            background: { type: "none" },
            contentPosition: "middle",
            contentBackground: null,
            items: [{ id: "b1", type: "button", label: { "en-US": "Go" } }],
          },
        ],
      },
      { destination: { type: "link", url: "https://example.com/offer", opensAs: "newTab" } }
    );
    const form = toCreativeEditorForm(withButton);

    expect(buildCreativePatch(form, withButton, "save").destination).toEqual({
      type: "link",
      url: "https://example.com/offer",
    });
    const noButton = { ...form, content: { ...form.content, sections: [] } } as TCreativeEditorForm;
    expect(buildCreativePatch(noButton, withButton, "save").destination).toBeNull();
  });

  test("Only when a creative opens it sends no delay", () => {
    const form = toCreativeEditorForm(withSurvey);
    const onOpen: TCreativeEditorForm = {
      ...form,
      distribution: { ...form.distribution, showOn: "creative" },
    };

    expect(buildCreativePatch(onOpen, withSurvey, "save").distribution).toMatchObject({
      showOn: "creative",
      triggers: [],
      delaySeconds: 0,
    });
  });

  test("a removed language takes the Pop-up's texts with it, and a new default keeps every text", () => {
    const form = toCreativeEditorForm(withSurvey);
    const removed = { ...form, languages: removeCreativeLanguage(form.languages, "de-DE") };
    const promoted = makeDefaultLanguage(form, "de-DE");

    const removedContent = buildCreativePatch(removed, withSurvey, "save").content as TPopupContent;
    expect(removedContent).toMatchObject({
      sections: [{ items: [{ text: { "en-US": "Join" } }, { surveyId: heldSurveyId }] }],
    });
    expect(removedContent.sections[0].items[0]).not.toHaveProperty(["text", "de-DE"]);
    expect(promoted.content).toEqual(form.content);
    expect(buildCreativePatch(promoted, withSurvey, "save")).toMatchObject({
      defaultLanguage: "de-DE",
      content: { sections: [{ items: [{ text: { "de-DE": "Mach mit", "en-US": "Join" } }, {}] }] },
    });
  });
});
