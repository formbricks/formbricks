import { block, buildSurvey, openText, t } from "./__mocks__/validation-issues-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getElementsWithEmptyFallbackValue } from "@/lib/utils/recall";
import {
  TEditorIssue,
  areIssueListsEqual,
  collectEditorIssues,
  getFieldIssue,
  getFlaggedPlaces,
  getIssueTargetIds,
  getPublishTargetStatus,
  getSurveyRuleIssues,
  isInlineIssueField,
  reconcileIssues,
  sortIssuesForSummary,
  toIssueFieldKey,
} from "./validation-issues";

const issue = (overrides: Partial<TEditorIssue>): TEditorIssue => ({
  key: `${overrides.targetId ?? overrides.tab}|${overrides.field}`,
  tab: "elements",
  targetId: null,
  level: "field",
  field: null,
  message: "message",
  location: null,
  ...overrides,
});

describe("getSurveyRuleIssues", () => {
  beforeEach(() => {
    vi.mocked(getElementsWithEmptyFallbackValue).mockReturnValue([]);
  });

  const base = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])]);

  test("is quiet for a survey that passes", () => {
    expect(getSurveyRuleIssues({ survey: base, selectedLanguageCode: "en" }, t)).toEqual([]);
  });

  test("points an empty recall fallback at its question", () => {
    vi.mocked(getElementsWithEmptyFallbackValue).mockReturnValue([openText({ default: "Q" }) as never]);

    expect(getSurveyRuleIssues({ survey: base, selectedLanguageCode: "en" }, t)).toEqual([
      expect.objectContaining({
        targetId: "q1",
        field: "fallback",
        message: "workspace.surveys.edit.fallback_missing",
      }),
    ]);
  });

  test("reports every question with an empty recall fallback, not just the first", () => {
    vi.mocked(getElementsWithEmptyFallbackValue).mockReturnValue([
      openText({ default: "A" }) as never,
      { ...openText({ default: "B" }), id: "q2" } as never,
    ]);

    expect(
      getSurveyRuleIssues({ survey: base, selectedLanguageCode: "en" }, t).map(
        (ruleIssue) => ruleIssue.targetId
      )
    ).toEqual(["q1", "q2"]);
  });

  test("refuses a response limit of 0 and one the survey has already reached", () => {
    const zero = { ...base, autoComplete: 0 } as TSurvey;
    const reached = { ...base, autoComplete: 5 } as TSurvey;

    expect(
      getSurveyRuleIssues({ survey: zero, selectedLanguageCode: "en", finishedResponseCount: 0 }, t)
    ).toEqual([
      expect.objectContaining({
        tab: "settings",
        field: "responseLimit",
        message: "workspace.surveys.edit.response_limit_can_t_be_set_to_0",
      }),
    ]);
    expect(
      getSurveyRuleIssues({ survey: reached, selectedLanguageCode: "en", finishedResponseCount: 5 }, t)
    ).toEqual([expect.objectContaining({ field: "responseLimit" })]);
    expect(
      getSurveyRuleIssues({ survey: reached, selectedLanguageCode: "en", finishedResponseCount: 4 }, t)
    ).toEqual([]);
  });

  test("needs a heading for the closed message of a link survey", () => {
    const survey = {
      ...base,
      surveyClosedMessage: { enabled: true, heading: "  ", subheading: "" },
    } as unknown as TSurvey;

    expect(getSurveyRuleIssues({ survey, selectedLanguageCode: "en" }, t)).toEqual([
      expect.objectContaining({ tab: "settings", field: "closedMessage" }),
    ]);
  });

  test("reports bad targeting filters of an app survey", () => {
    const survey = {
      ...base,
      type: "app",
      segment: {
        id: "temp",
        filters: [{ connector: "and", resource: { id: "invalid", name: "invalid", type: "invalid" } }],
        isPrivate: false,
        title: "temp",
        description: "",
        surveyId: "survey1",
      },
    } as unknown as TSurvey;

    expect(getSurveyRuleIssues({ survey, selectedLanguageCode: "en" }, t)).toEqual([
      expect.objectContaining({ tab: "settings", field: "targeting" }),
    ]);
  });
});

describe("collectEditorIssues", () => {
  beforeEach(() => {
    vi.mocked(getElementsWithEmptyFallbackValue).mockReturnValue([]);
  });

  const appSurvey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])], {
    type: "app",
    triggers: [],
  });
  const context = {
    survey: appSurvey,
    selectedLanguageCode: "en",
    targetStatus: "inProgress" as const,
    isOpenedByCreative: false,
    isCustomCssBlocking: false,
    locale: "en-US",
  };

  test("lists every problem together: a missing trigger, bad Custom CSS and the schema's own", () => {
    const survey = buildSurvey([block([openText({ default: "", de: "Name?" })])], {
      type: "app",
      triggers: [],
    });

    const issues = collectEditorIssues({ ...context, survey, isCustomCssBlocking: true }, t);

    // In the order of the tabs, then top to bottom: Questions, Settings, Styling.
    expect(issues.map((found) => found.field)).toEqual(["headline", "trigger", "customCss"]);
  });

  test("does not ask a draft for a trigger", () => {
    expect(collectEditorIssues({ ...context, targetStatus: "draft" }, t)).toEqual([]);
  });

  test("asks an app survey for a trigger when it is being published", () => {
    expect(collectEditorIssues(context, t)).toEqual([
      expect.objectContaining({ tab: "settings", field: "trigger" }),
    ]);
  });

  test("uses the last save for retired codes while the editor refreshes", () => {
    const storedSurvey = buildSurvey([], { status: "inProgress", highestQuestionNumber: 4 });
    const persistedSurvey = buildSurvey(
      [block([openText({ default: "Saved?" }, { id: "saved", code: "q5" })])],
      {
        status: "inProgress",
        highestQuestionNumber: 5,
      }
    );
    const replacement = openText({ default: "Name?", de: "Name?" }, { id: "replacement", code: "q5" });
    const survey = buildSurvey([block([replacement])], { status: "inProgress" });
    const publishedLock = { storedSurvey, unlockedOptionTexts: [] };

    expect(collectEditorIssues({ ...context, survey, publishedLock, persistedSurvey }, t)).toMatchObject([
      { targetId: "replacement", field: "code" },
    ]);
  });

  test("points a retired question code at the new question before saving", () => {
    const storedSurvey = buildSurvey([], { status: "inProgress", highestQuestionNumber: 5 });
    const question = openText({ default: "Name?", de: "Name?" }, { id: "replacement", code: "q5" });
    const survey = buildSurvey([block([question])], { status: "inProgress" });
    const publishedLock = { storedSurvey, unlockedOptionTexts: [] };

    expect(collectEditorIssues({ ...context, survey, publishedLock }, t)).toMatchObject([
      {
        targetId: "replacement",
        field: "code",
        message: 'workspace.surveys.edit.code_error_retired:{"highest":"q5"}',
      },
    ]);
  });

  describe("option texts the published lock refuses (ADR 0069)", () => {
    const fruit = (labels: [Record<string, string>, Record<string, string>]) => ({
      id: "q1",
      type: "multipleChoiceSingle",
      headline: { default: "Which plan are you on?", de: "Welcher Plan?" },
      required: true,
      choices: [
        { id: "c1", code: "1", label: labels[0] },
        { id: "c2", code: "2", label: labels[1], earlierLabels: { default: ["Pro"], de: ["Profi"] } },
      ],
    });
    const stored = buildSurvey(
      [
        block([
          fruit([
            { default: "Basic", de: "Basis" },
            { default: "Business", de: "Geschäft" },
          ]),
        ]),
      ],
      { status: "inProgress" }
    );
    const unlocked = [
      { elementId: "q1", list: "choices" as const, optionId: "c1", language: "default" },
      { elementId: "q1", list: "choices" as const, optionId: "c1", language: "de" },
    ];
    const lockContext = (labels: Record<string, string>) => ({
      ...context,
      survey: buildSurvey([block([fruit([labels, { default: "Business", de: "Geschäft" }])])], {
        status: "inProgress",
      }),
      publishedLock: { storedSurvey: stored, unlockedOptionTexts: unlocked },
    });

    test("puts a reused text on the option's own input, naming the option it belongs to, not the question", () => {
      expect(collectEditorIssues(lockContext({ default: "Pro", de: "Basis" }), t)).toEqual([
        expect.objectContaining({
          tab: "elements",
          targetId: "q1",
          level: "field",
          field: "choices.0.label",
          location: 'workspace.surveys.edit.issue_location_question:{"blockNumber":1,"questionNumber":1}',
          message:
            'workspace.surveys.edit.lock_explanation_option_text_reused:{"text":"Pro","option":"Business"}',
        }),
      ]);
    });

    test("names the language of a translation it refuses", () => {
      expect(collectEditorIssues(lockContext({ default: "Basic", de: "Profi" }), t)).toEqual([
        expect.objectContaining({
          field: "choices.0.label",
          message:
            'German: workspace.surveys.edit.lock_explanation_option_text_reused:{"text":"Profi","option":"Geschäft"}',
        }),
      ]);
    });

    test("finds nothing to refuse without the stored survey, as for a draft", () => {
      expect(
        collectEditorIssues({ ...lockContext({ default: "Pro", de: "Basis" }), publishedLock: undefined }, t)
      ).toEqual([]);
    });
  });

  describe("a CTA URL the stored survey already holds (ENG-2586)", () => {
    const cta = (buttonUrl: string) => ({
      id: "cta1",
      type: "cta",
      headline: { default: "Find out more", de: "Mehr erfahren" },
      required: false,
      buttonExternal: true,
      buttonUrl,
      ctaButtonLabel: { default: "Open", de: "Öffnen" },
    });
    const ctaContext = (buttonUrl: string, storedStatus: "draft" | "inProgress") => ({
      ...context,
      survey: buildSurvey([block([cta(buttonUrl)])], { status: storedStatus }),
      publishedLock: {
        storedSurvey: buildSurvey([block([cta("mailto:support")])], { status: storedStatus }),
        unlockedOptionTexts: [],
      },
    });

    test("does not flag the stored URL on a survey that has left draft", () => {
      expect(collectEditorIssues(ctaContext("mailto:support", "inProgress"), t)).toEqual([]);
    });

    test("flags a changed URL", () => {
      expect(collectEditorIssues(ctaContext("mailto:help", "inProgress"), t)).toEqual([
        expect.objectContaining({ targetId: "cta1", field: "buttonUrl" }),
      ]);
    });

    test("flags the stored URL when the draft is being published", () => {
      expect(collectEditorIssues(ctaContext("mailto:support", "draft"), t)).toEqual([
        expect.objectContaining({ targetId: "cta1", field: "buttonUrl" }),
      ]);
    });

    // A save just replaced the stored URL; the `survey` prop has not caught up with it yet (ENG-7503).
    test("checks against the latest successful save, not the stale stored survey", () => {
      const savedFix = buildSurvey([block([cta("https://example.com/support")])], { status: "inProgress" });
      expect(
        collectEditorIssues({ ...ctaContext("mailto:support", "inProgress"), persistedSurvey: savedFix }, t)
      ).toEqual([expect.objectContaining({ targetId: "cta1", field: "buttonUrl" })]);
    });
  });
});

describe("keeping issues in step with edits", () => {
  const headline = issue({ targetId: "q1", field: "headline" });
  const secondHeadline = issue({ targetId: "q2", field: "headline" });
  const trigger = issue({ tab: "settings", field: "trigger" });

  test("drops what was fixed", () => {
    expect(reconcileIssues(getFlaggedPlaces([headline, secondHeadline]), [secondHeadline])).toEqual([
      secondHeadline,
    ]);
  });

  test("does not flag a place that was not flagged: a question just added stays unmarked until the next publish", () => {
    expect(reconcileIssues(getFlaggedPlaces([headline]), [headline, secondHeadline])).toEqual([headline]);
  });

  test("flags a fixed place again when it is broken again", () => {
    const flagged = getFlaggedPlaces([headline, secondHeadline]);

    expect(reconcileIssues(flagged, [secondHeadline])).toEqual([secondHeadline]);
    expect(reconcileIssues(flagged, [headline, secondHeadline])).toEqual([headline, secondHeadline]);
  });

  test("keeps an issue with no card by its tab and field", () => {
    expect(
      reconcileIssues(getFlaggedPlaces([trigger]), [
        issue({ tab: "settings", field: "trigger", message: "new" }),
      ])
    ).toHaveLength(1);
    expect(
      reconcileIssues(getFlaggedPlaces([trigger]), [issue({ tab: "settings", field: "closedMessage" })])
    ).toEqual([]);
  });

  test("tells a changed list from an unchanged one", () => {
    expect(areIssueListsEqual([headline], [{ ...headline }])).toBe(true);
    expect(areIssueListsEqual([headline], [secondHeadline])).toBe(false);
    expect(areIssueListsEqual([headline], [])).toBe(false);
  });

  test("lists each marked card once", () => {
    expect(
      getIssueTargetIds([headline, issue({ targetId: "q1", field: "subheader" }), secondHeadline, trigger])
    ).toEqual(["q1", "q2"]);
  });

  test("orders the summary by tab, then top to bottom in the survey, whatever order the issues came in", () => {
    const survey = buildSurvey([
      { id: "block1", name: "Block 1", elements: [openText({ default: "A" })] },
      { id: "block2", name: "Block 2", elements: [{ ...openText({ default: "B" }), id: "q2" }] },
    ]);
    const language = issue({ tab: "language", languageCode: "de" });
    const flow = issue({ tab: "flow", targetId: "rule1" });

    // The second question's problem arrives first, as the schema can report it.
    expect(sortIssuesForSummary([language, trigger, flow, secondHeadline, headline], survey)).toEqual([
      headline,
      secondHeadline,
      flow,
      trigger,
      language,
    ]);
  });

  test("finds the issue of one field of one card", () => {
    expect(getFieldIssue([headline, secondHeadline], "q2", "headline")).toBe(secondHeadline);
    expect(getFieldIssue([headline], "q1", "subheader")).toBeUndefined();
  });
});

describe("field keys", () => {
  test("maps an input id to the schema field it edits", () => {
    expect(toIssueFieldKey("choice-2")).toBe("choices.2.label");
    expect(toIssueFieldKey("row-0")).toBe("rows.0.label");
    expect(toIssueFieldKey("column-3")).toBe("columns.3.label");
    expect(toIssueFieldKey("headline")).toBe("headline");
    expect(toIssueFieldKey("otherOptionPlaceholder")).toBe("otherOptionPlaceholder");
  });

  test("knows which fields have an input to sit next to", () => {
    expect(isInlineIssueField("headline")).toBe(true);
    expect(isInlineIssueField("choices.1.label")).toBe(true);
    expect(isInlineIssueField("buttonUrl")).toBe(false);
    expect(isInlineIssueField(null)).toBe(false);
  });
});

describe("getPublishTargetStatus", () => {
  test("sends a draft live, or paused when it has a publish date", () => {
    expect(getPublishTargetStatus({ status: "draft", publishOn: null })).toBe("inProgress");
    expect(getPublishTargetStatus({ status: "draft", publishOn: new Date() })).toBe("paused");
  });

  test("keeps the status of a survey that is already live", () => {
    expect(getPublishTargetStatus({ status: "inProgress", publishOn: null })).toBe("inProgress");
    expect(getPublishTargetStatus({ status: "paused", publishOn: null })).toBe("paused");
  });
});
