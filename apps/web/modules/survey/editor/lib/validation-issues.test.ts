import { block, buildSurvey, openText, ruleWithJump, t } from "./__mocks__/validation-issues-setup";
import { describe, expect, test } from "vitest";
import { getSchemaIssues } from "./validation-issues";

describe("getSchemaIssues", () => {
  test("finds nothing in a complete survey", () => {
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])]);
    expect(getSchemaIssues(survey, t, "en-US")).toEqual([]);
  });

  // ENG-7539 (CodeRabbit 4928619133): the editor holds a locked rule without the surveys it can't see; Save
  // and Publish must not flag it, as the server puts them back.
  test("finds nothing in a locked targeting rule that holds no survey the editor sees", () => {
    const lockedRule = {
      id: "clf01234567890123456789012",
      connector: null,
      resource: {
        id: "clf11234567890123456789012",
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveCompleted" },
        value: {
          surveyScope: "specific",
          surveyIds: [],
          within: { amount: 30, unit: "days" },
          hiddenSurveyCount: 1,
        },
      },
    };
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])], {
      segment: {
        id: "clsegment0000000000000001",
        title: "cl9dsxhzt0000qz0h5z6z6z61",
        description: null,
        isPrivate: true,
        filters: [lockedRule],
        workspaceId: "cl9dsxhzt0000qz0h5z6z6z62",
        surveys: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    expect(getSchemaIssues(survey, t, "en-US")).toEqual([]);
  });

  test("puts an empty question on its headline, with where it is and what to do", () => {
    const survey = buildSurvey([block([openText({ default: "", de: "Name?" })])]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        tab: "elements",
        targetId: "q1",
        level: "field",
        field: "headline",
        message: "workspace.surveys.edit.issue_enter_question",
        location: 'workspace.surveys.edit.issue_location_question:{"blockNumber":1,"questionNumber":1}',
      }),
    ]);
  });

  test("reports a missing translation once per language, on the Language tab, not on the question", () => {
    const survey = buildSurvey([
      block([openText({ default: "Name?", de: "" }, { subheader: { default: "Hint", de: "" } })]),
    ]);

    const issues = getSchemaIssues(survey, t, "en-US");

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ tab: "language", targetId: null, languageCode: "de" });
    expect(issues[0].message).toContain("workspace.surveys.edit.issue_language_missing_translations");
    expect(issues[0].message).toContain('"count":2');
  });

  test("counts a translation that is absent, not just empty, the same way: a language added to the survey has no entry yet", () => {
    const survey = buildSurvey([block([openText({ default: "Name?" }, { subheader: { default: "Hint" } })])]);

    const issues = getSchemaIssues(survey, t, "en-US");

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ tab: "language", targetId: null, languageCode: "de" });
    expect(issues[0].message).toContain('"count":2');
  });

  test("names a field the schema rejects with its own wording by the label the author sees", () => {
    const survey = buildSurvey([
      block([
        {
          id: "q1",
          type: "multipleChoiceSingle",
          headline: { default: "Pick one", de: "Wähle eins" },
          required: true,
          shuffleOption: "random",
          choices: [
            { id: "c1", label: { default: "A", de: "A" } },
            { id: "c2", label: { default: "B", de: "B" } },
          ],
        },
      ]),
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        targetId: "q1",
        field: "shuffleOption",
        message:
          'workspace.surveys.edit.issue_check_field:{"field":"workspace.surveys.edit.field_label_shuffle_option"}',
      }),
    ]);
  });

  test("counts a translation missing from one matrix row against its language", () => {
    const survey = buildSurvey([
      block([
        {
          id: "matrix1",
          type: "matrix",
          headline: { default: "How satisfied?", de: "Wie zufrieden?" },
          required: true,
          rows: [
            { id: "r1", label: { default: "Design", de: "Design" } },
            { id: "r2", label: { default: "Performance", de: undefined } },
          ],
          columns: [
            { id: "c1", label: { default: "Good", de: "Gut" } },
            { id: "c2", label: { default: "Bad", de: "Schlecht" } },
          ],
        },
      ]),
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        tab: "language",
        targetId: null,
        languageCode: "de",
        message: expect.stringContaining('"count":1'),
      }),
    ]);
  });

  test("puts an empty choice on its own input, whatever the schema calls it", () => {
    const survey = buildSurvey([
      block([
        {
          id: "q1",
          type: "multipleChoiceSingle",
          headline: { default: "Pick one", de: "Wähle eins" },
          required: true,
          choices: [
            { id: "c1", label: { default: "", de: "A" } },
            { id: "c2", label: { default: "B", de: "B" } },
          ],
        },
      ]),
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        targetId: "q1",
        level: "field",
        field: "choices.0.label",
        message: "workspace.surveys.edit.issue_enter_option",
      }),
    ]);
  });

  test("puts an empty matrix row and column on their inputs", () => {
    const survey = buildSurvey([
      block([
        {
          id: "matrix1",
          type: "matrix",
          headline: { default: "How satisfied?", de: "Wie zufrieden?" },
          required: true,
          rows: [{ id: "r1", label: { default: "", de: "Design" } }],
          columns: [{ id: "c1", label: { default: "", de: "Gut" } }],
        },
      ]),
    ]);

    expect(getSchemaIssues(survey, t, "en-US").map(({ field, message }) => ({ field, message }))).toEqual([
      { field: "rows.0.label", message: "workspace.surveys.edit.issue_enter_row" },
      { field: "columns.0.label", message: "workspace.surveys.edit.issue_enter_column" },
    ]);
  });

  test("puts an empty welcome card headline on the card's own headline input", () => {
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])], {
      welcomeCard: {
        enabled: true,
        headline: { default: "", de: "Hallo" },
        timeToFinish: false,
        showResponseCount: false,
      },
    });

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        targetId: "start",
        field: "headline",
        level: "field",
        message: "workspace.surveys.edit.issue_enter_headline",
        location: "common.welcome_card",
      }),
    ]);
  });

  test("reports an empty redirect URL once, without the schema's card prefix", () => {
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])], {
      endings: [{ id: "end2", type: "redirectToUrl", url: "", label: "Go" }],
    });

    const messages = getSchemaIssues(survey, t, "en-US")
      .filter((issue) => issue.targetId === "end2")
      .map((issue) => issue.message);
    expect(messages).toEqual(["Redirect URL cannot be empty"]);
  });

  test("puts an empty ending card headline on that ending", () => {
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])], {
      endings: [{ id: "end1", type: "endScreen", headline: { default: "", de: "Danke" } }],
    });

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        targetId: "end1",
        field: "headline",
        message: "workspace.surveys.edit.issue_enter_headline",
      }),
    ]);
  });

  test("lists a show-if that is not finished on the Flow tab, not on its question", () => {
    const condition = {
      id: "cl9dsxhzt0000qz0h5z6z6c01",
      connector: "and",
      conditions: [
        {
          id: "cl9dsxhzt0000qz0h5z6z6c02",
          leftOperand: { type: "element", value: "q1" },
          operator: "equals",
        },
      ],
    };
    const survey = buildSurvey([
      { id: "block1", name: "Block 1", elements: [openText({ default: "Name?", de: "Name?" })] },
      {
        id: "block2",
        name: "Block 2",
        elements: [{ ...openText({ default: "Age?", de: "Alter?" }), id: "q2", showIf: condition }],
      },
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        tab: "flow",
        targetId: "q2",
        field: "showIf",
        location: 'workspace.surveys.edit.issue_location_question:{"blockNumber":2,"questionNumber":1}',
        // Said in the author's words, not the schema's ("Right operand is required for operator ...").
        message: expect.stringContaining("workspace.surveys.edit.issue_show_if_value"),
      }),
    ]);
  });

  test("counts a broken show-if once, and tells a question's from one of its options'", () => {
    const unfinished = (id: string) => ({
      id,
      connector: "and",
      conditions: [
        {
          id: `${id}x`,
          leftOperand: { type: "element", value: "q1" },
          operator: "equals",
        },
      ],
    });
    const survey = buildSurvey([
      { id: "block1", name: "Block 1", elements: [openText({ default: "Name?", de: "Name?" })] },
      {
        id: "block2",
        name: "Block 2",
        elements: [
          {
            id: "q2",
            type: "multipleChoiceSingle",
            headline: { default: "Pick one", de: "Wähle eins" },
            required: true,
            showIf: unfinished("cl9dsxhzt0000qz0h5z6z6d01"),
            choices: [
              {
                id: "c1",
                label: { default: "A", de: "A" },
                showIf: unfinished("cl9dsxhzt0000qz0h5z6z6d02"),
              },
              { id: "c2", label: { default: "B", de: "B" } },
            ],
          },
        ],
      },
    ]);

    // The schema reports each of the two conditions twice; each is one problem.
    expect(
      getSchemaIssues(survey, t, "en-US").map(({ tab, targetId, field }) => ({ tab, targetId, field }))
    ).toEqual([
      { tab: "flow", targetId: "q2", field: "showIf" },
      { tab: "flow", targetId: "q2", field: "choices.0.showIf" },
    ]);
  });

  test("lists a block's own show-if on the Flow tab, against the block", () => {
    const condition = {
      id: "cl9dsxhzt0000qz0h5z6z6c01",
      connector: "and",
      conditions: [
        {
          id: "cl9dsxhzt0000qz0h5z6z6c02",
          leftOperand: { type: "element", value: "q1" },
          operator: "equals",
        },
      ],
    };
    const survey = buildSurvey([
      { id: "block1", name: "Block 1", elements: [openText({ default: "Name?", de: "Name?" })] },
      {
        id: "block2",
        name: "Block 2",
        showIf: condition,
        elements: [{ ...openText({ default: "Age?", de: "Alter?" }), id: "q2" }],
      },
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({ tab: "flow", targetId: "block2", field: "showIf" }),
    ]);
  });

  test("says a rule's unfinished condition in the author's words, against the rule", () => {
    const survey = buildSurvey([
      {
        id: "block1",
        name: "Block 1",
        elements: [openText({ default: "Name?", de: "Name?" })],
        logic: [
          {
            id: "rule1",
            conditions: {
              id: "cl9dsxhzt0000qz0h5z6z6c01",
              connector: "and",
              conditions: [
                {
                  id: "cl9dsxhzt0000qz0h5z6z6c02",
                  leftOperand: { type: "element", value: "q1" },
                  operator: "equals",
                },
              ],
            },
            actions: [{ id: "cl9dsxhzt0000qz0h5z6z6c03", objective: "jumpToBlock", target: "block2" }],
          },
        ],
      },
      {
        id: "block2",
        name: "Block 2",
        elements: [{ ...openText({ default: "Age?", de: "Alter?" }), id: "q2" }],
      },
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        tab: "flow",
        targetId: "rule1",
        message: "workspace.surveys.edit.issue_show_if_value",
      }),
    ]);
  });

  test("says a jump with no destination once, however many ways the schema objects to it", () => {
    const survey = buildSurvey([
      { ...block([openText({ default: "Name?", de: "Name?" })]), logic: [ruleWithJump("", true)] },
    ]);

    const found = getSchemaIssues(survey, t, "en-US").filter((issue) => issue.targetId === "rule1");

    expect(new Set(found.map((issue) => issue.message))).toEqual(
      new Set(["workspace.surveys.edit.issue_rule_choose_destination"])
    );
    // They share one key, so the collected list keeps a single entry.
    expect(new Set(found.map((issue) => issue.key)).size).toBe(1);
  });
});
