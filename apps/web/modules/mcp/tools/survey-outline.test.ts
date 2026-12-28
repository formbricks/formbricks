import { describe, expect, test } from "vitest";
import { MCP_SURVEY_OUTLINE_HEADLINE_MAX, filterSurveyBlocks, surveyOutline } from "./survey-outline";

const condition = { id: "c1", leftOperand: { type: "element", value: "q1" }, operator: "isSubmitted" };

const survey = {
  id: "survey1",
  name: "Brands",
  type: "link",
  status: "draft",
  updatedAt: "2026-12-04T10:00:00.000Z",
  defaultLanguage: "en-US",
  customCss: { light: "", dark: "" },
  welcomeCard: { enabled: false },
  blocks: [
    {
      id: "b1",
      name: "Awareness",
      elements: [
        {
          id: "q1",
          type: "multipleChoiceMulti",
          code: "aware",
          headline: { "de-DE": "Welche Marken?", "en-US": "Which <b>brands</b> do you know?" },
          required: true,
          choices: [{ id: "acme" }, { id: "globex" }, { id: "none" }],
          validation: { logic: "and", rules: [{ id: "r1", type: "minSelections", params: { min: 1 } }] },
        },
      ],
    },
    {
      id: "b2",
      name: "Ranking",
      showIf: {
        id: "g1",
        connector: "and",
        conditions: [condition, { id: "g2", connector: "or", conditions: [condition, condition] }],
      },
      logic: [
        { id: "l1", conditions: { id: "g3", connector: "and", conditions: [condition] }, actions: [] },
        { id: "l2", conditions: { id: "g4", connector: "and", conditions: [] }, actions: [] },
      ],
      elements: [
        {
          id: "q2",
          type: "ranking",
          headline: { "en-US": "x".repeat(200) },
          optionsCopiedFrom: "q1",
          showIf: { id: "g5", connector: "and", conditions: [condition] },
        },
        { id: "q3", type: "matrix", headline: { "en-US": "Rate" }, rows: [{}, {}], columns: [{}, {}, {}] },
        {
          id: "q4",
          type: "formFields",
          headline: { "en-US": "Organization" },
          fields: [{ id: "name" }, { id: "site", validation: { rules: [{}, {}] } }],
        },
      ],
    },
  ],
  endings: [{ id: "end1", type: "endScreen", headline: { "en-US": "Thanks" } }],
  startLogic: [{ id: "s1" }],
};

describe("surveyOutline (ENG-7264)", () => {
  test("keeps the structure and counts, and drops content", () => {
    const outline = surveyOutline(survey);

    expect(outline).toEqual({
      id: "survey1",
      name: "Brands",
      type: "link",
      status: "draft",
      updatedAt: "2026-12-04T10:00:00.000Z",
      defaultLanguage: "en-US",
      blocks: [
        {
          id: "b1",
          name: "Awareness",
          showIfConditionCount: 0,
          logicRuleCount: 0,
          logicConditionCount: 0,
          elements: [
            {
              id: "q1",
              type: "multipleChoiceMulti",
              code: "aware",
              headline: "Which brands do you know?",
              required: true,
              choiceCount: 3,
              showIfConditionCount: 0,
              validationRuleCount: 1,
            },
          ],
        },
        {
          id: "b2",
          name: "Ranking",
          showIfConditionCount: 3,
          logicRuleCount: 2,
          logicConditionCount: 1,
          elements: [
            {
              id: "q2",
              type: "ranking",
              headline: `${"x".repeat(MCP_SURVEY_OUTLINE_HEADLINE_MAX - 1)}…`,
              optionsCopiedFrom: "q1",
              showIfConditionCount: 1,
              validationRuleCount: 0,
            },
            {
              id: "q3",
              type: "matrix",
              headline: "Rate",
              rowCount: 2,
              columnCount: 3,
              showIfConditionCount: 0,
              validationRuleCount: 0,
            },
            {
              id: "q4",
              type: "formFields",
              headline: "Organization",
              fieldCount: 2,
              showIfConditionCount: 0,
              validationRuleCount: 2,
            },
          ],
        },
      ],
      endings: [{ id: "end1", type: "endScreen" }],
      startLogicRuleCount: 1,
    });
  });

  test("falls back to the first headline language left after a `lang` filter", () => {
    const outline = surveyOutline({
      ...survey,
      blocks: [
        { id: "b1", name: "B", elements: [{ id: "q1", type: "openText", headline: { "de-DE": "Hallo" } }] },
      ],
    });

    expect(outline).toMatchObject({ blocks: [{ elements: [{ headline: "Hallo" }] }] });
  });

  test("counts conditions nested past the request's older depth limits", () => {
    // A valid tree can nest hundreds of groups (the request depth cap is 256). Group 34, with one
    // condition, used to read as an empty group: the outline reported no conditions at all.
    let group: Record<string, unknown> = { id: "deep", connector: "and", conditions: [condition] };
    for (let depth = 0; depth < 40; depth += 1) {
      group = { id: `g${String(depth)}`, connector: "and", conditions: [group] };
    }

    const outline = surveyOutline({
      ...survey,
      blocks: [{ id: "b1", name: "B", showIf: group, elements: [] }],
    });

    expect(outline.blocks).toMatchObject([{ showIfConditionCount: 1 }]);
  });
});

describe("outline headlines (ENG-7264)", () => {
  const headlineOf = (text: string) =>
    (
      surveyOutline({
        defaultLanguage: "en-US",
        blocks: [{ id: "b1", elements: [{ id: "q1", type: "openText", headline: { "en-US": text } }] }],
      }) as { blocks: { elements: { headline?: string }[] }[] }
    ).blocks[0].elements[0].headline;

  test("reads the text of editor markup, entities decoded", () => {
    expect(headlineOf("<p>Tom &amp; <b>Jerry</b></p>")).toBe("Tom & Jerry");
  });

  test("parses only the start of a body-sized headline", () => {
    // The visible word sits past the 2,000 characters the outline parses, so it must not appear.
    expect(headlineOf(`${"<b></b>".repeat(429)}VISIBLE`)).not.toContain("VISIBLE");
  });

  test("stays bounded on a body-sized headline of unclosed tags", () => {
    const headline = headlineOf("<".repeat(1_000_000));

    expect(headline?.length).toBeLessThanOrEqual(MCP_SURVEY_OUTLINE_HEADLINE_MAX);
  });
});

describe("filterSurveyBlocks (ENG-7264)", () => {
  test("keeps the named blocks in survey order and reports the rest", () => {
    const { data, blockFilter } = filterSurveyBlocks(survey, ["b2", "gone", "b1"]);

    expect((data.blocks as { id: string }[]).map((block) => block.id)).toEqual(["b1", "b2"]);
    expect(blockFilter).toEqual({ requested: ["b2", "gone", "b1"], blockCount: 2, missing: ["gone"] });
    expect(data.customCss).toEqual(survey.customCss);
  });

  test("an empty filter returns no blocks", () => {
    expect(filterSurveyBlocks(survey, ["gone"]).data.blocks).toEqual([]);
  });
});
