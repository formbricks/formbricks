import { block, buildSurvey, openText, ruleWithJump, t } from "./__mocks__/validation-issues-setup";
import { describe, expect, test } from "vitest";
import { getSchemaIssues } from "./validation-issues";

describe("getSchemaIssues", () => {
  test("keeps a rule's missing value and missing destination as two different problems on the rule", () => {
    const survey = buildSurvey([
      { ...block([openText({ default: "Name?", de: "Name?" })]), logic: [ruleWithJump("", false)] },
    ]);

    const messages = new Set(
      getSchemaIssues(survey, t, "en-US")
        .filter((issue) => issue.targetId === "rule1")
        .map((issue) => issue.message)
    );

    expect(messages).toEqual(
      new Set([
        "workspace.surveys.edit.issue_show_if_value",
        "workspace.surveys.edit.issue_rule_choose_destination",
      ])
    );
  });

  test("says a rule before the first question once too, in the author's words", () => {
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])], {
      startLogic: [{ ...ruleWithJump("", true), id: "start1" }],
    });

    const messages = getSchemaIssues(survey, t, "en-US")
      .filter((issue) => issue.targetId === "start1")
      .map((issue) => issue.message);

    expect(messages).toContain("workspace.surveys.edit.issue_rule_choose_destination");
    expect(messages.some((message) => /no longer exists/i.test(message))).toBe(false);
  });

  test("names the block when the destination was deleted", () => {
    const survey = buildSurvey([
      {
        ...block([openText({ default: "Name?", de: "Name?" })]),
        logic: [ruleWithJump("deletedblock", true)],
      },
    ]);

    const messages = getSchemaIssues(survey, t, "en-US")
      .filter((issue) => issue.targetId === "rule1")
      .map((issue) => issue.message);

    expect(messages.length).toBeGreaterThan(0);
    expect(
      messages.every((message) => message.startsWith("workspace.surveys.edit.logic_jump_destination_missing"))
    ).toBe(true);
  });

  test("keeps duplicate choice labels out of the missing-translation count", () => {
    const survey = buildSurvey([
      block([
        {
          id: "q1",
          type: "multipleChoiceSingle",
          headline: { default: "Pick one", de: "Wähle eins" },
          required: true,
          shuffleOption: "none",
          choices: [
            { id: "c1", label: { default: "A", de: "Gleich" } },
            { id: "c2", label: { default: "B", de: "Gleich" } },
          ],
        },
      ]),
    ]);

    const issues = getSchemaIssues(survey, t, "en-US");

    expect(issues.length).toBeGreaterThan(0);
    expect(issues.some((found) => found.tab === "language")).toBe(false);
    expect(issues[0]).toMatchObject({ tab: "elements", targetId: "q1" });
  });

  test("names the language of duplicate labels, in the editor's words and without the question's number", () => {
    const survey = buildSurvey([
      block([
        {
          id: "q1",
          type: "multipleChoiceSingle",
          headline: { default: "Pick one", de: "Wähle eins" },
          required: true,
          shuffleOption: "none",
          choices: [
            { id: "c1", label: { default: "A", de: "Gleich" } },
            { id: "c2", label: { default: "B", de: "Gleich" } },
          ],
        },
      ]),
    ]);

    const [issue] = getSchemaIssues(survey, t, "en-US");

    expect(issue.message).toBe('workspace.surveys.edit.issue_duplicate_choices_in:{"languages":"German"}');
  });

  describe("duplicate labels", () => {
    const matrix = (rows: [string, string][], columns: [string, string][]) => ({
      id: "q1",
      type: "matrix",
      headline: { default: "Rate", de: "Bewerte" },
      required: true,
      shuffleOption: "none",
      rows: rows.map(([en, de], i) => ({ id: `r${i}`, label: { default: en, de } })),
      columns: columns.map(([en, de], i) => ({ id: `c${i}`, label: { default: en, de } })),
    });
    const choice = (labels: [string, string][]) => ({
      id: "q1",
      type: "multipleChoiceSingle",
      headline: { default: "Pick", de: "Wähle" },
      required: true,
      shuffleOption: "none",
      choices: labels.map(([en, de], i) => ({ id: `c${i}`, label: { default: en, de } })),
    });
    const messagesOf = (element: Record<string, unknown>) =>
      getSchemaIssues(buildSurvey([block([element])]), t, "en-US").map((found) => found.message);

    test("rows and columns name the language they repeat in", () => {
      expect(
        messagesOf(
          matrix(
            [
              ["A", "Gleich"],
              ["B", "Gleich"],
            ],
            [
              ["X", "X1"],
              ["Y", "Y1"],
            ]
          )
        )
      ).toEqual(['workspace.surveys.edit.issue_duplicate_rows_in:{"languages":"German"}']);
      expect(
        messagesOf(
          matrix(
            [
              ["A", "A1"],
              ["B", "B1"],
            ],
            [
              ["X", "Gleich"],
              ["Y", "Gleich"],
            ]
          )
        )
      ).toEqual(['workspace.surveys.edit.issue_duplicate_columns_in:{"languages":"German"}']);
    });

    test("a repeat in the default text names the default language", () => {
      const english = (kind: string) =>
        `workspace.surveys.edit.issue_duplicate_${kind}_in:{"languages":"English"}`;
      const same: [string, string][] = [
        ["Same", "A1"],
        ["Same", "B1"],
      ];
      const apart: [string, string][] = [
        ["X", "X1"],
        ["Y", "Y1"],
      ];

      expect(messagesOf(matrix(same, apart))).toEqual([english("rows")]);
      expect(messagesOf(matrix(apart, same))).toEqual([english("columns")]);
      expect(messagesOf(choice(same))).toEqual([english("choices")]);
    });

    test("a survey in one language says no language at all", () => {
      const same: [string, string][] = [
        ["Same", "A1"],
        ["Same", "B1"],
      ];
      const apart: [string, string][] = [
        ["X", "X1"],
        ["Y", "Y1"],
      ];
      const messages = (element: Record<string, unknown>) =>
        getSchemaIssues(buildSurvey([block([element])], { languages: [] }), t, "en-US").map(
          (found) => found.message
        );

      expect(messages(matrix(same, apart))).toEqual(["workspace.surveys.edit.issue_duplicate_rows"]);
      expect(messages(matrix(apart, same))).toEqual(["workspace.surveys.edit.issue_duplicate_columns"]);
      expect(messages(choice(same))).toEqual(["workspace.surveys.edit.issue_duplicate_choices"]);
    });
  });

  test("lists a block fallback that points at a deleted block as a rule problem, translated, on the block", () => {
    const rule = {
      id: "rule1",
      conditions: {
        id: "group1",
        connector: "and",
        conditions: [{ id: "cond1", leftOperand: { type: "element", value: "q1" }, operator: "isSubmitted" }],
      },
      actions: [{ id: "action1", objective: "jumpToBlock", target: "block2" }],
    };
    const survey = buildSurvey([
      { ...block([openText({ default: "Name?", de: "Name?" })]), logic: [rule], logicFallback: "gone" },
      {
        id: "block2",
        name: "Block 2",
        elements: [{ ...openText({ default: "Age?", de: "Alter?" }), id: "q2" }],
      },
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        tab: "flow",
        targetId: "block1",
        message: expect.stringContaining("logic_fallback_destination_missing"),
      }),
    ]);
  });

  test("sends the schema's response limit error to Settings, on the response limit, in the editor's words", () => {
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])], {
      autoComplete: 0,
    });

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        tab: "settings",
        targetId: null,
        field: "responseLimit",
        message: "workspace.surveys.edit.response_limit_can_t_be_set_to_0",
      }),
    ]);
  });

  test("does not ask for a value when the operator takes none", () => {
    const survey = buildSurvey([
      {
        id: "block1",
        name: "Block 1",
        elements: [openText({ default: "Name?", de: "Name?" })],
      },
      {
        id: "block2",
        name: "Block 2",
        elements: [
          {
            ...openText({ default: "Age?", de: "Alter?" }),
            id: "q2",
            showIf: {
              id: "cl9dsxhzt0000qz0h5z6z6c01",
              connector: "and",
              conditions: [
                {
                  id: "cl9dsxhzt0000qz0h5z6z6c02",
                  leftOperand: { type: "element", value: "q1" },
                  operator: "isSubmitted",
                  rightOperand: { type: "static", value: "x" },
                },
              ],
            },
          },
        ],
      },
    ]);

    const found = getSchemaIssues(survey, t, "en-US").filter((entry) => entry.tab === "flow");

    expect(found.length).toBeGreaterThan(0);
    expect(found.some((entry) => entry.message.includes("issue_show_if_value"))).toBe(false);
  });

  test("puts a block's own button label problem on the block, against the label's field", () => {
    const survey = buildSurvey([
      {
        ...block([openText({ default: "Name?", de: "Name?" })]),
        buttonLabel: { default: 5, de: "Weiter" },
      },
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({ tab: "elements", targetId: "block1", field: "buttonLabel" }),
    ]);
  });

  test("words an empty matrix row and an empty column as what to enter", () => {
    const survey = buildSurvey([
      block([
        {
          id: "q1",
          type: "matrix",
          headline: { default: "Rate", de: "Bewerte" },
          required: true,
          shuffleOption: "none",
          rows: [{ id: "r1", label: { default: "", de: "Zeile" } }],
          columns: [{ id: "c1", label: { default: "", de: "Spalte" } }],
        },
      ]),
    ]);

    const messages = getSchemaIssues(survey, t, "en-US").map((found) => found.message);

    expect(messages).toEqual(
      expect.arrayContaining([
        "workspace.surveys.edit.issue_enter_row",
        "workspace.surveys.edit.issue_enter_column",
      ])
    );
  });

  test("asks for more images when a picture question has too few", () => {
    const survey = buildSurvey([
      block([
        {
          id: "q1",
          type: "pictureSelection",
          headline: { default: "Pick", de: "Wähle" },
          required: true,
          allowMulti: false,
          choices: [{ id: "c1", imageUrl: "https://example.com/a.png" }],
        },
      ]),
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        targetId: "q1",
        message: expect.stringContaining("issue_add_at_least_images"),
      }),
    ]);
  });

  test("tells a question code another question already uses", () => {
    const survey = buildSurvey([
      block([{ ...openText({ default: "A?", de: "A?" }), code: "same" }]),
      {
        id: "block2",
        name: "Block 2",
        elements: [{ ...openText({ default: "B?", de: "B?" }), id: "q2", code: "same" }],
      },
    ]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({ tab: "elements", field: "code" }),
    ]);
  });

  test("puts a problem about the survey as a whole on the tab it most likely lives on", () => {
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])], {
      followUps: [{ bogus: true }],
    });

    const found = getSchemaIssues(survey, t, "en-US");

    expect(found.length).toBeGreaterThan(0);
    for (const issue of found) {
      expect(issue).toEqual(
        expect.objectContaining({ tab: "followUps", targetId: null, field: "followUps" })
      );
    }
  });

  test("lists an unfinished rule before the first question on the Flow tab, against the rule", () => {
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })])], {
      startLogic: [
        {
          id: "start1",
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
          actions: [{ id: "cl9dsxhzt0000qz0h5z6z6c03", objective: "jumpToBlock", target: "block1" }],
        },
      ],
    });

    expect(getSchemaIssues(survey, t, "en-US")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tab: "flow",
          targetId: "start1",
          message: "workspace.surveys.edit.issue_show_if_value",
        }),
      ])
    );
  });

  test("flags an empty block name on the block, not on a question", () => {
    const survey = buildSurvey([block([openText({ default: "Name?", de: "Name?" })], "")]);

    expect(getSchemaIssues(survey, t, "en-US")).toEqual([
      expect.objectContaining({
        targetId: "block1",
        field: "name",
        message: "workspace.surveys.edit.issue_enter_block_name",
      }),
    ]);
  });
});
