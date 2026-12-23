import { describe, expect, test } from "vitest";
import type { TShowConditionSingle, TShowConditions } from "@formbricks/types/show-conditions";
import type { TBannerForm, TCreativeDistributionForm, TCreativeEditorForm } from "./editor-form";
import { PUBLISH_ISSUE_TABS, getInvalidParamTab, getPublishIssues, getSaveIssues } from "./publish-check";

// Styling has no publish rules; the workspace look is a complete one.
const workspaceTheme = {
  customStyles: false,
  backgroundColor: null,
  textColor: null,
  borderColor: null,
  fontWeight: null,
  fontSize: { desktop: null, phone: null },
  paddingX: { desktop: null, phone: null },
  paddingY: { desktop: null, phone: null },
};

const everyPageView: TCreativeDistributionForm = {
  showOn: "pageView",
  actionClassIds: [],
  conditions: null,
  displayPercentage: null,
  delaySeconds: 0,
};

const readyButton: TCreativeEditorForm = {
  name: "Site feedback",
  content: { type: "feedbackButton", label: "Feedback", icon: "messageSquare" },
  destination: { type: "survey", surveyId: "clsurvey0000000000000001" },
  styling: {
    type: "feedbackButton",
    position: { desktop: { edge: "right", offset: 50 }, phone: null },
    theme: { ...workspaceTheme, borderRadius: null },
  },
  distribution: everyPageView,
  schedule: { startAt: null, endAt: null },
  languages: { defaultLanguage: "en-US", others: [], texts: {}, autoSelectLanguage: null },
};

const readyBanner: TCreativeEditorForm = {
  name: "Maintenance",
  content: {
    type: "banner",
    message: [{ text: "Down tonight from 02:00." }],
    hasButton: false,
    buttonLabel: "",
    dismissible: true,
    accessibleName: "",
  },
  destination: { type: "survey", surveyId: null },
  styling: {
    type: "banner",
    position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
    theme: workspaceTheme,
  },
  distribution: everyPageView,
  schedule: { startAt: null, endAt: null },
  languages: { defaultLanguage: "en-US", others: [], texts: {}, autoSelectLanguage: null },
};

const withDistribution = (patch: Partial<TCreativeDistributionForm>): TCreativeEditorForm => ({
  ...readyButton,
  distribution: { ...everyPageView, ...patch },
});

const urlCondition = (value: string): TShowConditionSingle => ({
  id: "clcondition0000000000001",
  leftOperand: { type: "page", value: "currentUrl" },
  operator: "contains",
  rightOperand: { type: "static", value },
});

const showWhen = (...conditions: TShowConditionSingle[]): TShowConditions => ({
  id: "clgroup00000000000000001",
  connector: "and",
  conditions,
});

const withBanner = (patch: Partial<TBannerForm>): TCreativeEditorForm => ({
  ...readyBanner,
  content: { ...(readyBanner.content as TBannerForm), ...patch },
});

describe("getPublishIssues", () => {
  test("a complete feedback button and a notice-only banner publish", () => {
    expect(getPublishIssues(readyButton)).toEqual([]);
    expect(getPublishIssues(readyBanner)).toEqual([]);
  });

  test("a feedback button needs a name, a label and the survey it opens", () => {
    expect(
      getPublishIssues({
        ...readyButton,
        name: "  ",
        content: { type: "feedbackButton", label: " ", icon: null },
        destination: { type: "survey", surveyId: null },
      })
    ).toEqual(["name_missing", "label_missing", "survey_missing"]);
  });

  test("a banner needs a message with text, and a button needs a label and a Destination", () => {
    expect(getPublishIssues(withBanner({ message: [{ text: "  " }] }))).toEqual(["message_missing"]);
    expect(getPublishIssues(withBanner({ hasButton: true, buttonLabel: "" }))).toEqual([
      "button_label_missing",
      "survey_missing",
    ]);
  });

  test("a Pop-up Destination needs its Pop-up picked", () => {
    const opening = (popupId: string | null): TCreativeEditorForm => ({
      ...readyButton,
      destination: { type: "popup", popupId },
    });

    expect(getPublishIssues(opening(null))).toEqual(["popup_missing"]);
    expect(getPublishIssues(opening("clpopup00000000000000001"))).toEqual([]);
    expect(PUBLISH_ISSUE_TABS.popup_missing).toBe("content");
  });

  test("a link Destination must be a full http(s) link", () => {
    const link = (url: string): TCreativeEditorForm => ({
      ...readyButton,
      destination: { type: "link", url },
    });

    expect(getPublishIssues(link(""))).toEqual(["link_invalid"]);
    expect(getPublishIssues(link("javascript:alert(1)"))).toEqual(["link_invalid"]);
    expect(getPublishIssues(link("www.example.com"))).toEqual(["link_invalid"]);
    // A host the browser can't open (review finding: these were accepted).
    expect(getPublishIssues(link("https://asdasd."))).toEqual(["link_invalid"]);
    expect(getPublishIssues(link("https://asd"))).toEqual(["link_invalid"]);
    expect(getPublishIssues(link(" https://example.com/help "))).toEqual([]);
  });

  test("a survey that can no longer be a Destination blocks Publish, on the Content tab", () => {
    const notAllowed = { notAllowedSurveyIds: ["clsurvey0000000000000001"] };

    expect(getPublishIssues(readyButton, notAllowed)).toEqual(["survey_not_allowed"]);
    expect(PUBLISH_ISSUE_TABS.survey_not_allowed).toBe("content");
    expect(getPublishIssues(readyButton, { notAllowedSurveyIds: ["clsurvey0000000000000002"] })).toEqual([]);
  });

  test("an end at or before the start blocks Publish, and is sent to Settings, where Schedule is", () => {
    const start = new Date("2026-11-01T02:00:00.000Z");
    expect(getPublishIssues({ ...readyButton, schedule: { startAt: start, endAt: start } })).toEqual([
      "end_before_start",
    ]);
    expect(PUBLISH_ISSUE_TABS.end_before_start).toBe("settings");
    expect(
      getPublishIssues({
        ...readyButton,
        schedule: { startAt: start, endAt: new Date("2026-11-01T04:00:00.000Z") },
      })
    ).toEqual([]);
  });
});

describe("Settings checks", () => {
  test("a creative shown on an action can't publish without one, and is sent to Settings", () => {
    const noAction = withDistribution({ showOn: "action", actionClassIds: [] });

    expect(getPublishIssues(noAction)).toEqual(["action_missing"]);
    expect(PUBLISH_ISSUE_TABS.action_missing).toBe("settings");
    expect(
      getPublishIssues(withDistribution({ showOn: "action", actionClassIds: ["clactionclass00000000001"] }))
    ).toEqual([]);
  });

  test("actions kept from an earlier switch don't count once Every page view is picked", () => {
    expect(getPublishIssues(withDistribution({ showOn: "pageView", actionClassIds: [] }))).toEqual([]);
  });

  test("a draft shown on an action saves without one; a published one doesn't", () => {
    const noAction = withDistribution({ showOn: "action", actionClassIds: [] });

    expect(getSaveIssues(noAction, { published: false })).toEqual([]);
    expect(getSaveIssues(noAction, { published: true })).toEqual(["action_missing"]);
  });

  test("a Show when condition without its value blocks even a draft's save, since the API refuses it", () => {
    const blank = withDistribution({ conditions: showWhen(urlCondition("  ")) });

    expect(getSaveIssues(blank, { published: false })).toEqual(["condition_incomplete"]);
    expect(getPublishIssues(blank)).toEqual(["condition_incomplete"]);
    expect(PUBLISH_ISSUE_TABS.condition_incomplete).toBe("settings");
    expect(getPublishIssues(withDistribution({ conditions: showWhen(urlCondition("/plans")) }))).toEqual([]);
  });
});

describe("getSaveIssues", () => {
  test("a draft with gaps still saves", () => {
    expect(
      getSaveIssues(
        { ...readyButton, content: { type: "feedbackButton", label: "", icon: null } },
        { published: false }
      )
    ).toEqual([]);
    expect(
      getSaveIssues({ ...readyButton, destination: { type: "link", url: "" } }, { published: false })
    ).toEqual([]);
  });

  test("a draft can't be saved without a name, with a broken link, or with an end before the start", () => {
    const start = new Date("2026-11-01T02:00:00.000Z");
    expect(
      getSaveIssues(
        {
          ...readyButton,
          name: "",
          destination: { type: "link", url: "example" },
          schedule: { startAt: start, endAt: new Date("2026-10-31T02:00:00.000Z") },
        },
        { published: false }
      )
    ).toEqual(["name_missing", "link_invalid", "end_before_start"]);
  });

  test("a published creative saves only what it could publish", () => {
    const unlabelled: TCreativeEditorForm = {
      ...readyButton,
      content: { type: "feedbackButton", label: "", icon: null },
    };
    expect(getSaveIssues(unlabelled, { published: true })).toEqual(["label_missing"]);
  });
});

describe("getInvalidParamTab", () => {
  test("sends each refused field of a v3 write to the tab that edits it", () => {
    expect(getInvalidParamTab("content.label.en-US")).toBe("content");
    expect(getInvalidParamTab("destination.surveyId")).toBe("content");
    expect(getInvalidParamTab("defaultLanguage")).toBe("language");
    expect(getInvalidParamTab("languages[0].code")).toBe("language");
    expect(getInvalidParamTab("styling.theme.fontSize.desktop")).toBe("styling");
    expect(getInvalidParamTab("distribution.triggers")).toBe("settings");
    expect(getInvalidParamTab("schedule.endAt")).toBe("settings");
    expect(getInvalidParamTab("name")).toBeNull();
    expect(getInvalidParamTab("status")).toBeNull();
  });

  test("a text refused in a language other than the default is the Language tab's", () => {
    expect(getInvalidParamTab("content.sections[0].items[1].text.de-DE", "en-US")).toBe("language");
    expect(getInvalidParamTab("content.sections[0].items[1].text.de-DE[3].link", "en-US")).toBe("language");
    // A run's own `text` after the language is not the field the language follows.
    expect(getInvalidParamTab("content.sections[0].items[1].text.de-DE.0.text", "en-US")).toBe("language");
    expect(getInvalidParamTab("content.accessibleName.de-DE", "en-US")).toBe("language");
    expect(getInvalidParamTab("content.sections[0].items[1].text.en-US", "en-US")).toBe("content");
    expect(getInvalidParamTab("content.label.en-US", "en-US")).toBe("content");
    expect(getInvalidParamTab("content.sections[0].id", "en-US")).toBe("content");
  });
});

describe("Pop-up", () => {
  const popupForm = (
    items: unknown[],
    destination: TCreativeEditorForm["destination"] = { type: "survey", surveyId: null }
  ): TCreativeEditorForm => ({
    ...readyButton,
    name: "Offer",
    content: {
      type: "popup",
      accessibleName: null,
      sections: [
        {
          id: "s1",
          background: { type: "none" },
          contentPosition: "middle",
          contentBackground: null,
          items,
        },
      ],
    } as TCreativeEditorForm["content"],
    destination,
  });
  const headline = { id: "h1", type: "headline", text: { "en-US": "Join our beta" } };

  test("publishing needs content and a name for screen readers", () => {
    expect(getPublishIssues(popupForm([]))).toEqual(["popup_content_missing", "popup_name_missing"]);
    expect(getPublishIssues(popupForm([headline]))).toEqual([]);
  });

  test("publishing needs the Survey item's survey, the Button's label and Destination, an upload's file", () => {
    expect(getPublishIssues(popupForm([headline, { id: "sv", type: "survey", surveyId: null }]))).toEqual([
      "popup_survey_missing",
    ]);
    expect(
      getPublishIssues(popupForm([headline, { id: "b", type: "button", label: { "en-US": "" } }]))
    ).toEqual(["popup_button_label_missing", "survey_missing"]);
    expect(
      getPublishIssues(
        popupForm([headline, { id: "b", type: "button", label: { "en-US": "Go" } }], {
          type: "link",
          url: "",
        })
      )
    ).toEqual(["link_invalid"]);
    expect(
      getPublishIssues(
        popupForm([
          headline,
          { id: "i", type: "image", source: "upload", url: null, width: "full", alt: null },
        ])
      )
    ).toEqual(["popup_image_missing"]);
  });

  test("a Pop-up without a Button has no Destination to check, and a draft saves with gaps", () => {
    expect(getPublishIssues(popupForm([headline], { type: "link", url: "" }))).toEqual([]);
    expect(getSaveIssues(popupForm([]), { published: false })).toEqual([]);
    expect(getSaveIssues(popupForm([]), { published: true })).toEqual([
      "popup_content_missing",
      "popup_name_missing",
    ]);
  });

  test("its content issues are fixed on the Content tab, a translation's on the Language tab", () => {
    expect(PUBLISH_ISSUE_TABS.popup_name_missing).toBe("content");
    expect(PUBLISH_ISSUE_TABS.popup_image_missing).toBe("content");
    expect(PUBLISH_ISSUE_TABS.popup_text_too_long).toBe("content");
    expect(PUBLISH_ISSUE_TABS.popup_translation_too_long).toBe("language");
  });

  test("a Text over its caps blocks a draft's save too, as the server refuses it in any status", () => {
    const longText = { id: "t", type: "text", text: { "en-US": [{ text: "x".repeat(2001) }] } };
    expect(getSaveIssues(popupForm([longText]), { published: false })).toEqual(["popup_text_too_long"]);
    const translated = {
      ...popupForm([headline, { ...longText, text: { "en-US": [], "de-DE": longText.text["en-US"] } }]),
      languages: {
        defaultLanguage: "en-US",
        others: [{ code: "de-DE", enabled: true }],
        texts: {},
        autoSelectLanguage: null,
      },
    } as TCreativeEditorForm;
    expect(getSaveIssues(translated, { published: false })).toEqual(["popup_translation_too_long"]);
  });

  test("publishing marks a held survey that can no longer be held", () => {
    const held = popupForm([headline, { id: "sv", type: "survey", surveyId: "clsurvey0000000000000009" }]);
    expect(getPublishIssues(held, { notAllowedSurveyIds: ["clsurvey0000000000000009"] })).toEqual([
      "popup_survey_not_allowed",
    ]);
  });
});
