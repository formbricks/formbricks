import { rule, t } from "./__mocks__/flow-outline-text-fixtures";
import { describe, expect, test } from "vitest";
import type { TConditionGroup } from "@formbricks/types/surveys/logic";
import {
  SURVEY_FLOW_FIXTURE_IDS as ids,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import {
  describeAction,
  describeBlockCounts,
  describeBlockShowIfParts,
  describeConditionGroup,
  describeConditionGroupParts,
  describeFirstStepParts,
  describeIfConditionParts,
  describeRuleCondition,
  describeRuleConditionParts,
  describeRuleSummary,
  summarizeRuleActions,
} from "./flow-outline-text";
import { type TFlowTextPart, toPlainText } from "./reference-chips";

describe("summarizeRuleActions: a rule row keeps to one line (ENG-6969 T2)", () => {
  test("the first action reads in full, the others fold into +N, and the jump is a trailing pill", () => {
    // Two calculations, then a jump to the Profile block.
    expect(summarizeRuleActions(rule(4, 3).actions, surveyFlowFixture, t)).toEqual({
      first: { kind: "calculate", label: "segment = “hot-lead”" },
      moreCount: 1,
      jump: { kind: "jump", target: "block", label: "Profile" },
    });
  });

  test("a jump listed before the other actions still trails, because it happens last", () => {
    const [first, second, jump] = rule(4, 3).actions;
    const summary = summarizeRuleActions([jump, first, second], surveyFlowFixture, t);

    expect(summary.first).toEqual({ kind: "calculate", label: "segment = “hot-lead”" });
    expect(summary.moreCount).toBe(1);
    expect(summary.jump).toEqual({ kind: "jump", target: "block", label: "Profile" });
  });

  test("a rule that only jumps is its pill alone", () => {
    expect(summarizeRuleActions(rule(4, 1).actions, surveyFlowFixture, t)).toEqual({
      moreCount: 0,
      jump: { kind: "jump", target: "ending", label: "Good to know bundles aren't for you" },
    });
  });

  test("without a jump every action after the first is counted", () => {
    const [first, second] = rule(4, 3).actions;
    expect(summarizeRuleActions([first, second, first], surveyFlowFixture, t)).toEqual({
      first: { kind: "calculate", label: "segment = “hot-lead”" },
      moreCount: 2,
    });
  });

  test("a second jump, written through the API, is counted rather than dropped", () => {
    const jump = rule(4, 3).actions[2];
    const summary = summarizeRuleActions([jump, jump], surveyFlowFixture, t);
    expect(summary.first).toBeUndefined();
    expect(summary.moreCount).toBe(1);
    expect(summary.jump?.label).toBe("Profile");
  });
});

describe("describeRuleSummary: the whole sentence, for the tooltip and the row's accessible name", () => {
  test("lists every action, with the destination last", () => {
    expect(describeRuleSummary(rule(4, 3), surveyFlowFixture, t)).toBe(
      "if “bundle” does_not_equal No bundle and score > tenure_days → segment = “hot-lead” · tenure_days = score → Profile"
    );
  });

  test("names what an action does when its text alone would not say it", () => {
    const requireAnswer = surveyFlowFixture.blocks
      .flatMap((block) => block.logic ?? [])
      .find((item) => item.actions.some((action) => action.objective === "requireAnswer"));
    expect(describeRuleSummary(requireAnswer!, surveyFlowFixture, t)).toMatch(/→ require_answer_to$/);

    const lowQuality = surveyFlowFixture.blocks
      .flatMap((block) => block.logic ?? [])
      .find((item) => item.id === ids.lowQuality.rule);
    // ENG-7437: its Pre-select answer step follows, naming the option by its label.
    expect(describeRuleSummary(lowQuality!, surveyFlowFixture, t)).toMatch(
      /→ mark_as_low_quality · Pre-select “Netflix \+ Prime Video” in “.+”$/
    );
  });

  test("a rule without conditions always runs", () => {
    const always = { ...rule(4, 1), conditions: { id: "g", connector: "and" as const, conditions: [] } };
    expect(describeRuleSummary(always, surveyFlowFixture, t)).toBe(
      "always_runs → Good to know bundles aren't for you"
    );
  });
});

describe("references as chips in rule summaries (ENG-6969 T3)", () => {
  const chips = (parts: TFlowTextPart[]) =>
    parts.flatMap((part) => (part.kind === "reference" ? [part.chip] : []));
  const texts = (parts: TFlowTextPart[]) =>
    parts.flatMap((part) => (part.kind === "text" ? [part.text] : []));

  test("questions, hidden fields, Embedded Data and survey info are chips; typed values are quoted text", () => {
    const parts = describeConditionGroupParts(rule(3, 2).conditions, surveyFlowFixture, t);
    expect(chips(parts)).toEqual([
      { kind: "reserved", label: "language" },
      { kind: "hiddenField", label: "seg" },
      { kind: "hiddenField", label: "seg" },
      { kind: "reserved", label: "country" },
    ]);

    const condition = describeConditionGroupParts(rule(4, 1).conditions, surveyFlowFixture, t);
    expect(chips(condition)[0]).toEqual({
      kind: "question",
      label: "bundle",
      elementType: "multipleChoiceSingle",
    });
    // An option label stays plain; text typed into the rule is the only thing in quotes.
    expect(texts(condition).join("")).toContain("No bundle");
    expect(texts(condition).join("")).not.toContain("“No bundle”");
    expect(texts(condition).join("")).toContain("“price”");
  });

  test("the plain form of the parts is the sentence the tooltip, aria-label and tests read", () => {
    for (const [blockIdx, ruleIdx] of [
      [0, 0],
      [2, 0],
      [3, 2],
      [4, 1],
      [5, 0],
    ]) {
      const parts = describeRuleConditionParts(rule(blockIdx, ruleIdx), surveyFlowFixture, t);
      expect(toPlainText(parts)).toBe(describeRuleCondition(rule(blockIdx, ruleIdx), surveyFlowFixture, t));
    }
  });

  test("a reference to something deleted is a missing chip", () => {
    const gone: TConditionGroup = {
      id: "g",
      connector: "and",
      conditions: [
        { id: "c1", leftOperand: { type: "element", value: "gone_q" }, operator: "isSubmitted" },
        { id: "c2", leftOperand: { type: "variable", value: "gone_field" }, operator: "isSet" },
      ],
    };
    expect(chips(describeConditionGroupParts(gone, surveyFlowFixture, t))).toEqual([
      { kind: "question", label: "gone_q", missing: true },
      { kind: "field", label: "gone_field", missing: true },
    ]);
  });

  // The shared fixture's CTA, `learn_more`, has no question code, as every CTA.
  const ctaClicked: TConditionGroup = {
    id: "g",
    connector: "and",
    conditions: [{ id: "c1", leftOperand: { type: "element", value: "learn_more" }, operator: "isClicked" }],
  };

  test("a CTA, which has no question code, is named by its headline instead of its ID (ENG-7036)", () => {
    const parts = describeConditionGroupParts(ctaClicked, surveyFlowFixture, t);

    expect(chips(parts)).toEqual([{ kind: "question", label: "Read about our panel", elementType: "cta" }]);
    expect(toPlainText(parts)).toBe("“Read about our panel” is_clicked");
  });

  test("a CTA with an empty headline falls back to its ID, so the chip is never blank", () => {
    const survey = structuredClone(surveyFlowFixture);
    const cta = survey.blocks.flatMap((block) => block.elements).find(({ id }) => id === "learn_more")!;
    cta.headline = { default: "" };

    expect(chips(describeConditionGroupParts(ctaClicked, survey, t))).toEqual([
      { kind: "question", label: "learn_more", elementType: "cta" },
    ]);
  });

  test("a Set value step: the field set and the formula's references are chips", () => {
    const parts = describeFirstStepParts(rule(1, 1).actions, surveyFlowFixture, t);
    expect(chips(parts)).toEqual([
      { kind: "field", label: "score" },
      { kind: "question", label: "sat_netflix", elementType: "rating" },
      { kind: "question", label: "sat_disney", elementType: "rating" },
    ]);
    expect(toPlainText(parts)).toBe(describeAction(rule(1, 1).actions[0], surveyFlowFixture, t).label);
  });

  test("a one-step calculation and Require answer, as chips in their sentence", () => {
    expect(chips(describeFirstStepParts(rule(1, 0).actions, surveyFlowFixture, t))).toEqual([
      { kind: "field", label: "score" },
      { kind: "question", label: "sat_netflix", elementType: "rating" },
    ]);
    const sentence = ((key: string, options?: { question?: string }) =>
      key.endsWith("require_answer_to") ? `Require an answer to ${options?.question}` : key) as never;
    const requireAnswer = describeFirstStepParts(rule(0, 0).actions, surveyFlowFixture, sentence);
    expect(requireAnswer).toEqual([
      { kind: "text", text: "Require an answer to " },
      {
        kind: "reference",
        chip: { kind: "question", label: "apple_reason", elementType: "openText" },
        plain: "“apple_reason”",
      },
    ]);
  });

  test("the first step skips the jump, which trails as a pill", () => {
    const jumpFirst = [rule(4, 3).actions[2], rule(4, 3).actions[0]];
    expect(toPlainText(describeFirstStepParts(jumpFirst, surveyFlowFixture, t))).toBe("segment = “hot-lead”");
    expect(describeFirstStepParts([rule(4, 3).actions[2]], surveyFlowFixture, t)).toEqual([]);
  });
});

describe("references as chips in show-if summaries (ENG-6969 T3)", () => {
  const chips = (parts: TFlowTextPart[]) =>
    parts.flatMap((part) => (part.kind === "reference" ? [part.chip] : []));
  const sentence = ((key: string, options?: { conditions?: string }) =>
    key.endsWith("show_block_if_chip")
      ? `Show block if ${options?.conditions}`
      : key.split(".").pop()) as never;
  const blockShowIf = surveyFlowFixture.blocks.find((block) => block.id === ids.blocks.heavyUsers)!.showIf!;
  const questionShowIf = surveyFlowFixture.blocks
    .flatMap((block) => block.elements)
    .find((element) => element.id === "apple_reason")!.showIf!;

  test("a block's chip: its sentence around the condition, the question a chip, option labels plain", () => {
    const parts = describeBlockShowIfParts(blockShowIf, surveyFlowFixture, sentence);
    expect(parts[0]).toEqual({ kind: "text", text: "Show block if " });
    expect(chips(parts)).toEqual([
      { kind: "question", label: "services", elementType: "multipleChoiceMulti" },
    ]);
    expect(toPlainText(parts)).toBe("Show block if “services” includes_all_of Netflix, Disney+, Prime Video");
  });

  test("a block's chip reads as its plain sentence for the aria-label", () => {
    expect(toPlainText(describeBlockShowIfParts(blockShowIf, surveyFlowFixture, sentence))).toBe(
      `Show block if ${describeConditionGroup(blockShowIf, surveyFlowFixture, sentence)}`
    );
  });

  test("an option's “Shown when” cell starts with If, its question a chip", () => {
    const parts = describeIfConditionParts(questionShowIf, surveyFlowFixture, t);
    expect(parts[0]).toEqual({ kind: "text", text: "if " });
    expect(chips(parts)).toEqual([{ kind: "question", label: "fav", elementType: "multipleChoiceSingle" }]);
    expect(toPlainText(parts)).toBe(`if ${describeConditionGroup(questionShowIf, surveyFlowFixture, t)}`);
  });

  test("a rule's condition starts the same way", () => {
    expect(describeRuleConditionParts(rule(4, 1), surveyFlowFixture, t)).toEqual(
      describeIfConditionParts(rule(4, 1).conditions, surveyFlowFixture, t)
    );
  });
});

describe("describeBlockCounts (ENG-6969 T15)", () => {
  const count = ((key: string, options?: { count?: number }) =>
    `${key.split(".").pop()}:${options?.count}`) as never;

  test("names the questions and the rules", () => {
    expect(describeBlockCounts({ elementCount: 4, ruleCount: 2 }, count)).toBe(
      "count_questions:4 · count_rules:2"
    );
  });

  test("leaves the rule count out when there are none", () => {
    expect(describeBlockCounts({ elementCount: 1, ruleCount: 0 }, count)).toBe("count_questions:1");
  });
});

describe("a condition on one field of a form", () => {
  const formSurvey = {
    ...surveyFlowFixture,
    blocks: [
      {
        id: "block",
        name: "Block 1",
        elements: [
          {
            id: "form",
            type: "formFields",
            code: "q1",
            headline: { default: "Your account" },
            required: false,
            fields: [{ id: "name", inputType: "text", required: false, label: { default: "Full name" } }],
          },
        ],
      },
    ],
  } as unknown as typeof surveyFlowFixture;

  const conditions = (fieldId: string): TConditionGroup => ({
    id: "group",
    connector: "and",
    conditions: [
      {
        id: "condition",
        leftOperand: { type: "element", value: "form", meta: { fieldId } },
        operator: "contains",
        rightOperand: { type: "static", value: "Ada" },
      },
    ],
  });

  test("names the question and the field, and a deleted field by its id", () => {
    expect(describeConditionGroup(conditions("name"), formSurvey, t)).toBe("“q1” Full name contains “Ada”");
    expect(describeConditionGroup(conditions("gone"), formSurvey, t)).toContain("“q1” gone");
  });
});
