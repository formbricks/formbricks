import { describe, expect, test } from "vitest";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { TSurveyBlock, TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { findBrowserFieldUse, getBrowserReadStorageKeys } from "./field-use";

/**
 * Where the browser reads an Embedded Data field (ADR 0072): the server sends an invite's value only for
 * these fields, and the editor's "Public value" warning shows on the same ones.
 */

const ingested = (name: string): TLinkedEmbeddedField => ({
  field: {
    key: null,
    name,
    source: "ingested",
    dataType: "string",
    locked: false,
    defaultValue: null,
  },
  link: { storageKey: name },
});

const computed = (name: string, storageKey: string): TLinkedEmbeddedField => ({
  field: {
    key: null,
    name,
    source: "computed",
    dataType: "number",
    locked: false,
    defaultValue: 0,
  },
  link: { storageKey },
});

const recall = (key: string) => `#recall:${key}/fallback:there#`;

const element = (id: string, headline = "How was it?", extra: Record<string, unknown> = {}) => ({
  id,
  type: "openText",
  headline: { default: headline },
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
  ...extra,
});

const ruleOn = (key: string, actions: TSurveyBlockLogic["actions"] = []): TSurveyBlockLogic => ({
  id: "rule0000000000000000001",
  conditions: {
    id: "group000000000000000001",
    connector: "and",
    conditions: [
      {
        id: "cond0000000000000000001",
        leftOperand: { type: "hiddenField", value: key },
        operator: "isSet",
      },
    ],
  },
  actions,
});

const block = (id: string, elements: unknown[], extra: Partial<TSurveyBlock> = {}): TSurveyBlock =>
  ({ id, name: id, elements, ...extra }) as TSurveyBlock;

const survey = (overrides: Partial<TSurvey> = {}): TSurvey =>
  ({
    id: "survey00000000000000001",
    welcomeCard: { enabled: false },
    blocks: [
      block("block0000000000000000001", [element("q1")]),
      block("block0000000000000000002", [element("q2")]),
    ],
    endings: [],
    startLogic: [],
    followUps: [],
    embeddedFields: [ingested("order"), ingested("agent"), computed("score", "scorekey000000000000001")],
    ...overrides,
  }) as unknown as TSurvey;

describe("findBrowserFieldUse", () => {
  test("a rule's condition on question 2's block reads the field", () => {
    const s = survey({
      blocks: [
        block("block0000000000000000001", [element("q1")]),
        block("block0000000000000000002", [element("q2")], { logic: [ruleOn("order")] }),
      ],
    });
    expect(findBrowserFieldUse(s, ingested("order"))).toEqual({ kind: "logic", elementIndex: 1 });
    expect(findBrowserFieldUse(s, ingested("agent"))).toBeNull();
  });

  test("a Set value's input reads the field, though its condition doesn't", () => {
    const setValue = {
      id: "action00000000000000001",
      objective: "calculate",
      variableId: "scorekey000000000000001",
      operator: "add",
      value: { type: "hiddenField", value: "agent" },
    } as TSurveyBlockLogic["actions"][number];
    const s = survey({
      blocks: [block("block0000000000000000001", [element("q1")], { logic: [ruleOn("order", [setValue])] })],
    });
    expect(findBrowserFieldUse(s, ingested("agent"))).toEqual({ kind: "logic", elementIndex: 0 });
  });

  test("a rule before the first question and a show-if read the field", () => {
    expect(findBrowserFieldUse(survey({ startLogic: [ruleOn("order")] }), ingested("order"))).toEqual({
      kind: "startLogic",
    });
    const showIf = ruleOn("agent").conditions;
    const s = survey({
      blocks: [block("block0000000000000000001", [element("q1"), element("q2", "Why?", { showIf })])],
    });
    expect(findBrowserFieldUse(s, ingested("agent"))).toEqual({ kind: "showIf", elementIndex: 1 });
  });

  test("recall in a question's headline, the welcome card and an ending's redirect URL read the field", () => {
    expect(
      findBrowserFieldUse(
        survey({ blocks: [block("b1", [element("q1"), element("q2", `Hi ${recall("order")}`)])] }),
        ingested("order")
      )
    ).toEqual({ kind: "recall", elementIndex: 1 });
    expect(
      findBrowserFieldUse(
        survey({
          welcomeCard: {
            enabled: true,
            headline: { default: recall("order") },
          } as unknown as TSurvey["welcomeCard"],
        }),
        ingested("order")
      )
    ).toEqual({ kind: "recallWelcome" });
    expect(
      findBrowserFieldUse(
        survey({
          endings: [
            {
              id: "end1",
              type: "redirectToUrl",
              url: `https://example.com/?o=${recall("order")}`,
              label: "x",
            },
          ] as TSurvey["endings"],
        }),
        ingested("order")
      )
    ).toEqual({ kind: "recallEnding" });
  });

  test("recall anywhere a question shows text counts, not only its headline", () => {
    const s = survey({
      blocks: [block("b1", [element("q1", "Plain", { placeholder: { default: recall("agent") } })])],
    });
    expect(findBrowserFieldUse(s, ingested("agent"))).toEqual({ kind: "recall", elementIndex: 0 });
  });

  test("a Pre-select answer whose text recalls the field reads it", () => {
    const preselect = {
      id: "action00000000000000002",
      objective: "preselectAnswer",
      target: "q2",
      value: { type: "static", value: recall("agent") },
    } as TSurveyBlockLogic["actions"][number];
    const s = survey({
      blocks: [
        block("b1", [element("q1")], {
          logic: [
            { ...ruleOn("order", [preselect]), conditions: { id: "g", connector: "and", conditions: [] } },
          ],
        }),
        block("b2", [element("q2")]),
      ],
    });
    expect(findBrowserFieldUse(s, ingested("agent"))).toEqual({ kind: "logic", elementIndex: 0 });
  });

  test("a field used only as a follow-up's recipient stays on the server", () => {
    const s = survey({
      followUps: [
        { id: "f1", deleted: false, action: { properties: { to: "order" } } },
      ] as TSurvey["followUps"],
    });
    expect(findBrowserFieldUse(s, ingested("order"))).toBeNull();
  });

  test("a computed field is the browser's own, never a value it is sent", () => {
    const s = survey({
      blocks: [
        block("b1", [element("q1", recall("scorekey000000000000001"))], {
          logic: [ruleOn("scorekey000000000000001")],
        }),
      ],
    });
    expect(findBrowserFieldUse(s, computed("score", "scorekey000000000000001"))).toBeNull();
  });
});

describe("getBrowserReadStorageKeys", () => {
  test("lists only the ingested fields the browser reads", () => {
    const s = survey({
      blocks: [block("b1", [element("q1", `Hi ${recall("agent")}`)])],
    });
    expect([...getBrowserReadStorageKeys(s)]).toEqual(["agent"]);
  });
});
