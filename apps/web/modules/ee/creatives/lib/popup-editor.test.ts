import { describe, expect, test } from "vitest";
import type { TPopupContent, TPopupItem, TPopupSection } from "./popup";
import {
  createPopupItem,
  createPopupSection,
  getPopupAddContentBlock,
  getPopupContentIssues,
  getPopupErrorRowIds,
  getPopupRecontactRule,
  popupHasHeadline,
  toPopupContentBody,
  withPopupText,
  withSectionPhoto,
} from "./popup-editor";

const LANGUAGES = { defaultLanguage: "en-US", others: [{ code: "de-DE" }] };

const sectionWith = (id: string, items: TPopupItem[]): TPopupSection => ({
  ...createPopupSection(id),
  items,
});
const contentWith = (...items: TPopupItem[]): TPopupContent => ({
  accessibleName: null,
  sections: [sectionWith("s1", items)],
});

const headline = (text: string, id = "h1"): TPopupItem => ({ id, type: "headline", text: { "en-US": text } });
const survey = (surveyId: string | null = "clsurvey0000000000000001"): TPopupItem => ({
  id: "sv1",
  type: "survey",
  surveyId,
});
const button = (label: string): TPopupItem => ({ id: "b1", type: "button", label: { "en-US": label } });

describe("new Sections and items", () => {
  test("a Section starts empty, without a background, its content in the middle", () => {
    expect(createPopupSection("s9")).toEqual({
      id: "s9",
      background: { type: "none" },
      contentPosition: "middle",
      contentBackground: null,
      items: [],
    });
  });

  test("each item starts in the language the Content tab writes in; a Button with its label", () => {
    const options = { id: "i1", language: "de-DE", buttonLabel: "Mehr erfahren" };
    expect(createPopupItem("image", options)).toEqual({
      id: "i1",
      type: "image",
      source: "upload",
      url: null,
      width: "full",
      alt: null,
    });
    expect(createPopupItem("headline", options)).toEqual({
      id: "i1",
      type: "headline",
      text: { "de-DE": "" },
    });
    expect(createPopupItem("text", options)).toEqual({ id: "i1", type: "text", text: { "de-DE": [] } });
    expect(createPopupItem("survey", options)).toEqual({ id: "i1", type: "survey", surveyId: null });
    expect(createPopupItem("button", options)).toEqual({
      id: "i1",
      type: "button",
      label: { "de-DE": "Mehr erfahren" },
    });
  });
});

describe("getPopupAddContentBlock", () => {
  test("Image, Headline and Text can always be added", () => {
    const full = contentWith(survey());
    expect(getPopupAddContentBlock(full, "image")).toBeNull();
    expect(getPopupAddContentBlock(full, "headline")).toBeNull();
    expect(getPopupAddContentBlock(full, "text")).toBeNull();
  });

  test("a Pop-up holds a survey or a Button, never both, and one of each at most", () => {
    const empty = contentWith();
    expect(getPopupAddContentBlock(empty, "survey")).toBeNull();
    expect(getPopupAddContentBlock(empty, "button")).toBeNull();

    const withSurvey = contentWith(survey());
    expect(getPopupAddContentBlock(withSurvey, "survey")).toBe("one_survey");
    expect(getPopupAddContentBlock(withSurvey, "button")).toBe("survey_or_button");

    const withButton = contentWith(button("Go"));
    expect(getPopupAddContentBlock(withButton, "button")).toBe("one_button");
    expect(getPopupAddContentBlock(withButton, "survey")).toBe("survey_or_button");
  });

  test("looks across every Section", () => {
    const content: TPopupContent = {
      accessibleName: null,
      sections: [sectionWith("s1", []), sectionWith("s2", [button("Go")])],
    };
    expect(getPopupAddContentBlock(content, "survey")).toBe("survey_or_button");
  });
});

describe("getPopupContentIssues", () => {
  test("a Pop-up with no content at all marks its first Section, and has no name", () => {
    expect(getPopupContentIssues(contentWith(), "en-US")).toEqual([
      { issue: "popup_content_missing", rowId: "s1" },
      { issue: "popup_name_missing", rowId: null },
    ]);
  });

  test("marks a Survey item without a survey, an upload without a file, a Button without a label", () => {
    const content = contentWith(
      headline("Hi"),
      survey(null),
      { id: "img", type: "image", source: "upload", url: null, width: "full", alt: null },
      { id: "logo", type: "image", source: "brandKitLogo", url: null, width: "small", alt: null }
    );
    expect(getPopupContentIssues(content, "en-US")).toEqual([
      { issue: "popup_survey_missing", rowId: "sv1" },
      { issue: "popup_image_missing", rowId: "img" },
    ]);
    expect(getPopupContentIssues(contentWith(headline("Hi"), button("  ")), "en-US")).toEqual([
      { issue: "popup_button_label_missing", rowId: "b1" },
    ]);
  });

  test("a default-language Headline or a screen-reader name names the Pop-up; a blank Headline is marked", () => {
    expect(getPopupContentIssues(contentWith(headline("Hi")), "en-US")).toEqual([]);
    expect(getPopupContentIssues(contentWith(headline(" ")), "en-US")).toEqual([
      { issue: "popup_name_missing", rowId: "h1" },
    ]);
    // Only the default language counts.
    expect(getPopupContentIssues(contentWith(headline("Hi")), "de-DE")).toEqual([
      { issue: "popup_name_missing", rowId: "h1" },
    ]);
    const named: TPopupContent = { ...contentWith(button("Go")), accessibleName: { "en-US": "Offer" } };
    expect(getPopupContentIssues(named, "en-US")).toEqual([]);
  });

  test("a blank Headline is marked even with a name left in the hidden screen-reader field", () => {
    const hidden: TPopupContent = { ...contentWith(headline(" ")), accessibleName: { "en-US": "Offer" } };
    expect(getPopupContentIssues(hidden, "en-US")).toEqual([{ issue: "popup_name_missing", rowId: "h1" }]);
  });
});

describe("getPopupErrorRowIds", () => {
  test("shows the dots of the flagged issues only, and the Button's for its Destination", () => {
    const content = contentWith(headline(""), button(""));
    expect(getPopupErrorRowIds(content, "en-US", [])).toEqual([]);
    expect(getPopupErrorRowIds(content, "en-US", ["popup_button_label_missing"])).toEqual(["b1"]);
    expect(getPopupErrorRowIds(content, "en-US", ["popup_name_missing", "link_invalid"])).toEqual([
      "h1",
      "b1",
    ]);
  });
});

describe("toPopupContentBody", () => {
  test("sends each text in the default language and in every declared language that has one", () => {
    const content = contentWith(
      { id: "h1", type: "headline", text: { "en-US": "Hi", "de-DE": "Hallo", "fr-FR": "Salut" } },
      {
        id: "t1",
        type: "text",
        text: { "en-US": [{ text: "Line one\nLine two" }], "de-DE": [{ text: " " }] },
      },
      { id: "b1", type: "button", label: { "de-DE": "Los" } }
    );

    expect(toPopupContentBody(content, LANGUAGES).sections[0].items).toEqual([
      // A removed language takes its texts with it.
      { id: "h1", type: "headline", text: { "en-US": "Hi", "de-DE": "Hallo" } },
      // A blank translation falls back to the default; line breaks are kept.
      { id: "t1", type: "text", text: { "en-US": [{ text: "Line one\nLine two" }] } },
      // The API needs the default language's key, written or not.
      { id: "b1", type: "button", label: { "en-US": "", "de-DE": "Los" } },
    ]);
  });

  test("an Image's text alternative is sent while any language has it, and the kit's logo carries no file", () => {
    const content = contentWith(
      {
        id: "i1",
        type: "image",
        source: "brandKitLogo",
        url: "/storage/w/public/a.png",
        width: "small",
        alt: { "en-US": " ", "de-DE": " " },
      },
      {
        id: "i2",
        type: "image",
        source: "upload",
        url: "/storage/w/public/b.gif",
        width: "full",
        alt: { "en-US": "Team" },
      }
    );

    expect(toPopupContentBody(content, LANGUAGES).sections[0].items).toEqual([
      { id: "i1", type: "image", source: "brandKitLogo", url: null, width: "small", alt: null },
      {
        id: "i2",
        type: "image",
        source: "upload",
        url: "/storage/w/public/b.gif",
        width: "full",
        alt: { "en-US": "Team" },
      },
    ]);
  });

  test("the screen-reader name goes out only while the Pop-up has no Headline", () => {
    const named = (items: TPopupItem[]): TPopupContent => ({
      ...contentWith(...items),
      accessibleName: withPopupText(null, "en-US", "Offer"),
    });

    expect(toPopupContentBody(named([button("Go")]), LANGUAGES).accessibleName).toEqual({ "en-US": "Offer" });
    expect(toPopupContentBody(named([headline("Hi"), button("Go")]), LANGUAGES).accessibleName).toBeNull();
    expect(popupHasHeadline(named([headline("")]))).toBe(true);
  });

  test("a new default language not written yet keeps the others' text alternatives and screen-reader name", () => {
    const content: TPopupContent = {
      accessibleName: { "en-US": "Offer" },
      sections: [
        sectionWith("s1", [
          {
            id: "i1",
            type: "image",
            source: "upload",
            url: "/storage/w/public/a.png",
            width: "full",
            alt: { "en-US": "Team" },
          },
          button("Go"),
        ]),
      ],
    };
    const germanDefault = { defaultLanguage: "de-DE", others: [{ code: "en-US" }] };
    const body = toPopupContentBody(content, germanDefault);

    expect(body.accessibleName).toEqual({ "de-DE": "", "en-US": "Offer" });
    expect(body.sections[0].items[0]).toMatchObject({ alt: { "de-DE": "", "en-US": "Team" } });
    // Publishing then asks for the default language's name.
    expect(getPopupContentIssues(body, "de-DE").map(({ issue }) => issue)).toContain("popup_name_missing");
  });

  test("keeps the survey a Survey item holds", () => {
    expect(toPopupContentBody(contentWith(survey()), LANGUAGES).sections[0].items).toEqual([survey()]);
  });
});

describe("withSectionPhoto", () => {
  test("a Section's first photo gets a white card behind its items, so the kit's text reads on any photo", () => {
    expect(withSectionPhoto(createPopupSection("s1"), "/storage/w/public/hero.png")).toMatchObject({
      background: { type: "photo", url: "/storage/w/public/hero.png" },
      contentBackground: { light: "#ffffff", dark: null },
    });
  });

  test("the author's content background stays, and a new file for a photo keeps None", () => {
    const tinted = { ...createPopupSection("s1"), contentBackground: { light: "#fef3c7", dark: null } };
    expect(withSectionPhoto(tinted, "/a.png").contentBackground).toEqual({ light: "#fef3c7", dark: null });

    const noCard: TPopupSection = {
      ...createPopupSection("s1"),
      background: { type: "photo", url: "/a.png" },
    };
    expect(withSectionPhoto(noCard, "/b.png").contentBackground).toBeNull();
  });
});

describe("getPopupRecontactRule", () => {
  test("the survey decides with a Survey item, the visit with a Button or with neither", () => {
    expect(getPopupRecontactRule(contentWith(headline("Hi"), survey()))).toBe("survey");
    expect(getPopupRecontactRule(contentWith(button("Go")))).toBe("button");
    expect(getPopupRecontactRule(contentWith(headline("Hi")))).toBe("neither");
  });
});
