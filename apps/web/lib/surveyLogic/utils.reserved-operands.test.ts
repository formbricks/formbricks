import "./__mocks__/utils-setup";
import { describe, expect, test, vi } from "vitest";
import { type TEmbeddedValueResponse } from "@formbricks/types/embedded-data-resolver";
import { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { TResponseData } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TConditionGroup, TSingleCondition } from "@formbricks/types/surveys/logic";
import { buildServerEmbeddedValues, evaluateLogic, performActions } from "./utils";

describe("reserved field operands, server engine (ENG-1840)", () => {
  const survey = {
    id: "survey1",
    name: "Survey 1",
    questions: [],
    blocks: [{ id: "block1", name: "Block 1", elements: [] }],
    variables: [],
    embeddedFields: [],
    hiddenFields: { enabled: true, fieldIds: [] },
    type: "link",
    status: "inProgress",
    languages: [],
    endings: [],
    welcomeCard: { enabled: false, showResponseCount: false, timeToFinish: false },
  } as unknown as TJsWorkspaceStateSurvey;

  const reservedGroup = (
    name: string,
    operator: TSingleCondition["operator"],
    rightOperand?: TSingleCondition["rightOperand"]
  ): TConditionGroup => ({
    id: "group1",
    connector: "and",
    conditions: [
      { id: "condition1", operator, leftOperand: { type: "reserved", value: name }, rightOperand },
    ],
  });

  const response = {
    id: "response1",
    surveyId: "survey1",
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
    updatedAt: new Date("2026-01-01T10:02:30.000Z"),
    finished: true,
    language: "de",
    data: {},
    variables: {},
    ttc: { _total: 150000 },
    meta: { country: "DE", url: "https://app.test/s/abc", source: "link" },
  } as unknown as TEmbeddedValueResponse;

  test("the full catalog resolves server-side, including server-only fields", () => {
    const values = buildServerEmbeddedValues(response, survey);

    expect(
      evaluateLogic(
        survey,
        {},
        {},
        reservedGroup("country", "equals", { type: "static", value: "DE" }),
        "en",
        values
      )
    ).toBe(true);
    // durationSeconds converts ttc milliseconds to seconds — 150000ms is 150s, so "> 60" holds.
    expect(
      evaluateLogic(
        survey,
        {},
        {},
        reservedGroup("durationSeconds", "isGreaterThan", { type: "static", value: 60 }),
        "en",
        values
      )
    ).toBe(true);
    expect(
      evaluateLogic(
        survey,
        {},
        {},
        reservedGroup("durationSeconds", "isLessThan", { type: "static", value: 60 }),
        "en",
        values
      )
    ).toBe(false);
    expect(
      evaluateLogic(
        survey,
        {},
        {},
        reservedGroup("finished", "equals", { type: "static", value: "true" }),
        "en",
        values
      )
    ).toBe(true);
  });

  test("a declared field of the same name still wins server-side", () => {
    const values = buildServerEmbeddedValues({ ...response, data: { country: "Declared answer" } }, survey);

    expect(
      evaluateLogic(
        survey,
        {},
        {},
        reservedGroup("country", "equals", { type: "static", value: "Declared answer" }),
        "en",
        values
      )
    ).toBe(true);
    expect(
      evaluateLogic(
        survey,
        {},
        {},
        reservedGroup("country", "equals", { type: "static", value: "DE" }),
        "en",
        values
      )
    ).toBe(false);
  });

  test("an unknown reserved name and a missing map both read as unset", () => {
    const values = buildServerEmbeddedValues(response, survey);

    expect(evaluateLogic(survey, {}, {}, reservedGroup("notACatalogEntry", "isSet"), "en", values)).toBe(
      false
    );
    // Callers with no response in hand (quota screening) pass nothing and get unset, not a throw.
    expect(evaluateLogic(survey, {}, {}, reservedGroup("country", "isSet"), "en")).toBe(false);
  });

  test("THE GRANDFATHER RULE, ENG-2538: a DECLARED but EMPTY field still owns its name", () => {
    // Red before ENG-2538. `mergeReservedValues`' spread only demotes the reserved value behind a key
    // that *exists*, so a survey declaring an optional `url` resolved the page address for every
    // response where the respondent left it blank — the normal case for a hidden field. The survey
    // parameter is what lets `dropShadowedReservedEntries` remove the entry instead.
    const declaringSurvey = {
      ...survey,
      hiddenFields: { enabled: true, fieldIds: ["url"] },
      embeddedFields: [
        { field: { name: "url", source: "ingested", dataType: "string" }, link: { storageKey: "url" } },
      ],
    } as unknown as TJsWorkspaceStateSurvey;

    const values = buildServerEmbeddedValues(response, declaringSurvey);

    // Not merely outranked — absent. A consumer that falls back on a missing key (recall renders the
    // author's fallback text) must see nothing here, not the reserved value.
    expect(values).not.toHaveProperty("url");
    expect(evaluateLogic(survey, {}, {}, reservedGroup("url", "isSet"), "en", values)).toBe(false);
    // Everything the survey does NOT declare keeps resolving.
    expect(values.country).toBe("DE");
    expect(values.source).toBe("link");
  });

  test("an ELEMENT id shadows a reserved name too, before the question is answered", () => {
    const declaringSurvey = {
      ...survey,
      blocks: [{ id: "block1", name: "Block 1", elements: [{ id: "url", type: "openText" }] }],
    } as unknown as TJsWorkspaceStateSurvey;

    expect(buildServerEmbeddedValues(response, declaringSurvey)).not.toHaveProperty("url");
  });

  test("a NUMBER reserved entry reaches logic already typed, so no coercion is needed", () => {
    // The invariant that makes the `reserved` coercion arm defensive rather than load-bearing: the
    // catalog read seam runs `coerceToEmbeddedDataType`, so a number-dataType entry is a JS number
    // here, never a numeric string. If this goes red the seam stopped coercing and that arm became
    // load-bearing, which is the only reason it is worth pinning separately.
    expect(typeof buildServerEmbeddedValues(response, survey).durationSeconds).toBe("number");
  });

  test("the coercion arm converts a reserved value that arrives as a string anyway", () => {
    // `mergeReservedValues` overlays `response.data` on the projection unconditionally, so a reserved
    // key that is also a response key carries that raw string past the seam above. The map is passed
    // directly because no authoring flow produces that overlap today — the reserved-name guard
    // refuses declaring one — so this pins the arm's behaviour rather than reproducing a bug.
    const numberVariableSurvey = {
      ...survey,
      variables: [{ id: "var_duration", name: "duration", type: "number", value: 150 }],
      embeddedFields: [
        {
          field: { name: "duration", source: "computed", dataType: "number" },
          link: { storageKey: "var_duration" },
        },
      ],
    } as unknown as TJsWorkspaceStateSurvey;

    const group: TConditionGroup = {
      id: "group1",
      connector: "and",
      conditions: [
        {
          id: "condition1",
          operator: "equals",
          leftOperand: { type: "variable", value: "var_duration" },
          rightOperand: { type: "reserved", value: "durationSeconds" },
        },
      ],
    };

    expect(
      evaluateLogic(numberVariableSurvey, {}, { var_duration: 150 }, group, "en", {
        durationSeconds: "150",
      })
    ).toBe(true);
  });
});

describe("ranking conditions on option ids (T21, ENG-6937)", () => {
  const rankingSurvey = {
    id: "survey1",
    blocks: [
      {
        id: "b1",
        name: "b1",
        elements: [
          {
            id: "rank",
            type: TSurveyElementTypeEnum.Ranking,
            headline: { default: "Rank" },
            required: false,
            choices: [
              { id: "netflix", label: { default: "Netflix" } },
              { id: "disney", label: { default: "Disney+" } },
              { id: "prime", label: { default: "Prime Video" } },
            ],
          },
        ],
      },
    ],
    variables: [],
    embeddedFields: [],
  } as unknown as TJsWorkspaceStateSurvey;

  const ranked = (operator: TSingleCondition["operator"], value: string[]): TConditionGroup => ({
    id: "g",
    connector: "and",
    conditions: [
      {
        id: "c",
        leftOperand: { type: "element", value: "rank" },
        operator,
        rightOperand: { type: "static", value },
      },
    ],
  });

  test("a ranking answer's labels are matched by option id: 'was ranked'", () => {
    const data: TResponseData = { rank: ["Prime Video", "Netflix"] };

    expect(evaluateLogic(rankingSurvey, data, {}, ranked("includesOneOf", ["netflix"]), "default")).toBe(
      true
    );
    expect(
      evaluateLogic(rankingSurvey, data, {}, ranked("includesAllOf", ["netflix", "prime"]), "default")
    ).toBe(true);
    expect(evaluateLogic(rankingSurvey, data, {}, ranked("includesOneOf", ["disney"]), "default")).toBe(
      false
    );
    expect(evaluateLogic(rankingSurvey, data, {}, ranked("doesNotIncludeOneOf", ["disney"]), "default")).toBe(
      true
    );
  });
});

/**
 * ENG-6935: a date field set by `now()` holds a full UTC timestamp. Conditions on it read the time
 * against another timestamp, and the day against a date picked in the editor (`compareDateValues`).
 */
describe("conditions on a date field holding a timestamp (ENG-6935)", () => {
  const CHECKED_IN = "checkedin000000000000001";
  const FOLLOW_UP = "followup0000000000000001";
  const NOW_VALUE = "2026-11-04T10:12:30.000Z";

  const dateField = (storageKey: string, name: string) => ({
    field: {
      key: null,
      name,
      source: "computed" as const,
      dataType: "date" as const,
      defaultValue: null,
      locked: false,
    },
    link: { storageKey },
  });
  const survey = {
    id: "datesurvey00000000000001",
    name: "Survey",
    type: "link",
    status: "inProgress",
    welcomeCard: { enabled: false },
    questions: [],
    blocks: [{ id: "block1", name: "Block 1", elements: [] }],
    endings: [],
    variables: [],
    embeddedFields: [dateField(CHECKED_IN, "checked_in_at"), dateField(FOLLOW_UP, "follow_up_at")],
    hiddenFields: { enabled: true, fieldIds: [] },
    languages: [],
  } as unknown as TJsWorkspaceStateSurvey;

  const variables = { [CHECKED_IN]: NOW_VALUE, [FOLLOW_UP]: "2026-11-04T09:00:00.000Z" };
  const check = (operator: TSingleCondition["operator"], right: TSingleCondition["rightOperand"]): boolean =>
    evaluateLogic(
      survey,
      {},
      variables,
      {
        id: "group1",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { type: "variable", value: CHECKED_IN },
            operator,
            rightOperand: right,
          },
        ],
      },
      "default"
    );
  const day = (value: string) => ({ type: "static" as const, value });

  test("against a picked date, the timestamp is that day: not after it, not before it, equal to it", () => {
    expect(check("isAfter", day("2026-11-03"))).toBe(true);
    expect(check("isAfter", day("2026-11-04"))).toBe(false);
    expect(check("isBefore", day("2026-11-05"))).toBe(true);
    expect(check("isBefore", day("2026-11-04"))).toBe(false);
    expect(check("equals", day("2026-11-04"))).toBe(true);
    expect(check("doesNotEqual", day("2026-11-04"))).toBe(false);
    expect(check("equals", day("2026-11-03"))).toBe(false);
  });

  test("against another timestamp, the time counts", () => {
    expect(check("isAfter", day("2026-11-04T10:00:00.000Z"))).toBe(true);
    expect(check("isBefore", day("2026-11-04T11:00:00.000Z"))).toBe(true);
    expect(check("isAfter", { type: "variable", value: FOLLOW_UP })).toBe(true);
    expect(check("isBefore", { type: "variable", value: FOLLOW_UP })).toBe(false);
    expect(check("equals", { type: "variable", value: FOLLOW_UP })).toBe(false);
  });

  test("an ingested date field holding a timestamp is the picked day, for equals as for before and after", () => {
    const VISIT = "visitedat000000000000001";
    const visitField = dateField(VISIT, "visited_at");
    const ingestedSurvey = {
      ...survey,
      embeddedFields: [
        ...(survey.embeddedFields ?? []),
        { ...visitField, field: { ...visitField.field, source: "ingested" } },
      ],
    } as unknown as TJsWorkspaceStateSurvey;
    const checkVisit = (operator: TSingleCondition["operator"], value: string): boolean =>
      evaluateLogic(
        ingestedSurvey,
        { [VISIT]: "2026-08-06T10:30:00.000Z" },
        {},
        {
          id: "group1",
          connector: "and",
          conditions: [
            {
              id: "condition1",
              leftOperand: { type: "hiddenField", value: VISIT },
              operator,
              rightOperand: day(value),
            },
          ],
        },
        "default"
      );

    expect(checkVisit("equals", "2026-08-06")).toBe(true);
    expect(checkVisit("doesNotEqual", "2026-08-06")).toBe(false);
    expect(checkVisit("isBefore", "2026-08-06")).toBe(false);
    expect(checkVisit("isAfter", "2026-08-06")).toBe(false);
    expect(checkVisit("equals", "2026-08-07")).toBe(false);
    // Two timestamps still compare instants.
    expect(checkVisit("equals", "2026-08-06T09:00:00.000Z")).toBe(false);
  });

  test("now() stores the full timestamp, and daysBetween reads it as its UTC day", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-04T22:30:00.000Z"));
    const daysSurvey = {
      ...survey,
      embeddedFields: [
        ...(survey.embeddedFields ?? []),
        {
          field: {
            key: null,
            name: "days",
            source: "computed" as const,
            dataType: "number" as const,
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: "days" },
        },
      ],
    } as TJsWorkspaceStateSurvey;
    const { calculations } = performActions(
      daysSurvey,
      [
        {
          id: "a1",
          objective: "calculate",
          variableId: CHECKED_IN,
          operator: "assign",
          value: { type: "expression", value: { type: "call", fn: "now", args: [] } },
        },
        {
          id: "a2",
          objective: "calculate",
          variableId: "days",
          operator: "assign",
          value: {
            type: "expression",
            value: {
              type: "call",
              fn: "daysBetween",
              args: [
                { type: "static", value: "2026-11-01" },
                { type: "variable", value: CHECKED_IN },
              ],
            },
          },
        },
      ],
      {},
      {}
    );
    vi.useRealTimers();

    expect(calculations[CHECKED_IN]).toBe("2026-11-04T22:30:00.000Z");
    expect(calculations.days).toBe(3);
  });
});

/**
 * ENG-7377: "Other" is on when any choice is the "other" option, not only the last one. The editor
 * puts "None of the above" after it, and the survey in the browser already checks every choice.
 */
describe('choice conditions when "Other" is not the last option (ENG-7377)', () => {
  const choices = [
    { id: "a", label: { default: "A" } },
    { id: "other", label: { default: "Other" } },
    { id: "none", label: { default: "None of the above" } },
  ];
  const choiceSurvey = {
    id: "survey1",
    blocks: [
      {
        id: "b1",
        name: "b1",
        elements: [
          {
            id: "single",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "Single" },
            required: false,
            choices,
          },
          {
            id: "multi",
            type: TSurveyElementTypeEnum.MultipleChoiceMulti,
            headline: { default: "Multi" },
            required: false,
            choices,
          },
        ],
      },
    ],
    variables: [],
    embeddedFields: [],
  } as unknown as TJsWorkspaceStateSurvey;

  const condition = (
    elementId: string,
    operator: TSingleCondition["operator"],
    value: string | string[]
  ): TConditionGroup => ({
    id: "g",
    connector: "and",
    conditions: [
      {
        id: "c",
        leftOperand: { type: "element", value: elementId },
        operator,
        rightOperand: { type: "static", value },
      },
    ],
  });

  test("a typed single-choice answer reads as 'other'", () => {
    const data: TResponseData = { single: "Something else" };

    expect(evaluateLogic(choiceSurvey, data, {}, condition("single", "equals", "other"), "default")).toBe(
      true
    );
  });

  test("a typed multi-choice answer reads as 'other' beside the options it names", () => {
    const data: TResponseData = { multi: ["A", "Something else"] };

    expect(
      evaluateLogic(choiceSurvey, data, {}, condition("multi", "includesAllOf", ["a", "other"]), "default")
    ).toBe(true);
  });
});
