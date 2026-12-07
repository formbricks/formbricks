import { describe, expect, test } from "vitest";
import { getCopiedOptionIds } from "./copied-options";
import {
  MAX_SERVER_FILLED_OPTIONS,
  applyCopiedOptionsPlan,
  planRequestedCopiedOptions,
} from "./copied-options-fill";
import { fillMissingCodes } from "./fill-missing-codes";
import { surveyFlowFixture } from "./test-fixtures/survey-flow-fixture";
import { type TSurvey, ZSurvey } from "./types";

/**
 * The copies a write asks the server to write for the caller (ENG-7264), as a plan and a build. The
 * copying itself is covered by `copied-options.test.ts`; this file covers the fill: which questions it
 * fills, what it refuses, and the budget the write shares with `rowsShownIf`.
 */

type TElementRecord = Record<string, unknown>;

const withSurvey = (patch: (survey: TSurvey) => void): TSurvey => {
  const survey = structuredClone(surveyFlowFixture);
  patch(survey);
  return survey;
};

const element = (survey: TSurvey, blockIdx: number, elementIdx: number) =>
  survey.blocks[blockIdx].elements[elementIdx] as unknown as TElementRecord;

const issuesOf = (survey: TSurvey) =>
  (ZSurvey.safeParse(survey).error?.issues ?? []).map((issue) => ({
    path: issue.path,
    message: issue.message,
  }));

const COPIED_FROM = (blockIdx: number, elementIdx: number) => [
  "blocks",
  blockIdx,
  "elements",
  elementIdx,
  "optionsCopiedFrom",
];

let sequence = 0;
const nextId = () => {
  sequence += 1;
  return `copiedid${String(sequence).padStart(16, "0")}`;
};

const sourceMulti = {
  id: "brands",
  type: "multipleChoiceMulti",
  choices: [
    { id: "acme", label: { default: "Acme", de: "Acme DE" }, code: "1" },
    { id: "globex", label: { default: "Globex", de: "Globex DE" }, code: "2", hidden: true },
    { id: "other", label: { default: "Other" }, code: "3" },
    { id: "none", label: { default: "None" }, code: "4" },
  ],
};

const anyId: unknown = expect.any(String);
const pickedIn = (operator: string, value: string | string[]) => ({
  id: anyId,
  connector: "and",
  conditions: [
    {
      id: anyId,
      leftOperand: { type: "element", value: "brands" },
      operator,
      rightOperand: { type: "static", value },
    },
  ],
});

describe("filling requested copies (ENG-7264)", () => {
  const blockOf = (...elements: unknown[]) => ({ id: "blk", name: "Page", elements });
  const target = (extra: Record<string, unknown> = {}) => ({
    id: "fav_brand",
    type: "multipleChoiceSingle",
    optionsCopiedFrom: "brands",
    ...extra,
  });
  const fill = (
    blocks: unknown[],
    settings: { isNew?: (elementId: string) => boolean; budget?: { remaining: number } } = {}
  ) => {
    const planned = planRequestedCopiedOptions(blocks, settings);
    return planned.ok
      ? { ok: true as const, blocks: applyCopiedOptionsPlan(blocks, planned.plan, nextId) }
      : planned;
  };
  const filled = (blocks: unknown[], settings?: Parameters<typeof fill>[1]) => {
    const result = fill(blocks, settings);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.blocks;
  };
  const choicesOf = (blocks: unknown[], blockIdx: number, elementIdx: number) =>
    (blocks[blockIdx] as { elements: { choices?: { id: string }[] }[] }).elements[elementIdx].choices;

  test("writes the copies for a question that names a source and sends no options", () => {
    const [block] = filled([blockOf(sourceMulti, target())]);

    expect((block as { elements: unknown[] }).elements[1]).toEqual({
      ...target(),
      choices: [
        {
          id: "acme",
          label: { default: "Acme", de: "Acme DE" },
          code: "1",
          showIf: pickedIn("includesOneOf", ["acme"]),
        },
        {
          id: "globex",
          label: { default: "Globex", de: "Globex DE" },
          code: "2",
          showIf: pickedIn("includesOneOf", ["globex"]),
        },
      ],
    });
  });

  test("keeps the reserved options the caller sent, after the copies", () => {
    const none = { id: "none", label: { default: "None of these" } };
    const blocks = filled([blockOf(sourceMulti, target({ choices: [none] }))]);

    expect(choicesOf(blocks, 0, 1)?.map((option) => option.id)).toEqual(["acme", "globex", "none"]);
    expect(choicesOf(blocks, 0, 1)?.[2]).toEqual(none);
  });

  test("leaves a question that already has options of its own exactly as sent", () => {
    const handWritten = target({ choices: [{ id: "acme", label: { default: "Acme" } }] });
    const blocks = [blockOf(sourceMulti, handWritten)];

    expect(filled(blocks)).toEqual(blocks);
  });

  test("leaves a question that is not new in this write exactly as sent", () => {
    const blocks = [blockOf(sourceMulti, target())];

    expect(filled(blocks, { isNew: (id) => id !== "fav_brand" })).toEqual(blocks);
  });

  test("fills a chain in document order, across blocks", () => {
    const second = { id: "second", type: "ranking", optionsCopiedFrom: "fav_brand" };
    const blocks = filled([blockOf(sourceMulti), blockOf(target(), second)]);

    expect(choicesOf(blocks, 1, 1)?.map((option) => option.id)).toEqual(["acme", "globex"]);
  });

  test("reports a link it cannot fill at the question's optionsCopiedFrom", () => {
    const cases: [unknown[], string][] = [
      [[blockOf(target(), sourceMulti)], "later_source"],
      [[blockOf({ ...target(), optionsCopiedFrom: "nowhere" })], "missing_source"],
      [
        [
          blockOf(
            { id: "pics", type: "pictureSelection", choices: [{ id: "p1", imageUrl: "https://x/1.png" }] },
            target({ optionsCopiedFrom: "pics" })
          ),
        ],
        "incompatible_source",
      ],
    ];

    for (const [blocks, kind] of cases) {
      const result = fill(blocks);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.issues[0]).toMatchObject({ kind });
      expect(!result.ok && result.issues[0].path[result.issues[0].path.length - 1]).toBe("optionsCopiedFrom");
    }
  });

  test("reports a source with no options to copy", () => {
    const result = fill([blockOf({ ...sourceMulti, choices: [] }, target())]);

    expect(!result.ok && result.issues).toEqual([
      expect.objectContaining({ kind: "no_options", path: COPIED_FROM(0, 1) }),
    ]);
  });

  test("stores a question that sends only other and none as sent when its source has nothing to copy", () => {
    const reservedOnly = [
      { id: "other", label: { default: "Other" } },
      { id: "none", label: { default: "None" } },
    ];
    const blocks = [blockOf({ ...sourceMulti, choices: reservedOnly }, target({ choices: reservedOnly }))];

    expect(fill(blocks)).toEqual({ ok: true, blocks });
  });

  test("refuses a write that asks for more copies than the budget", () => {
    const manyOptions = Array.from({ length: 1000 }, (_, index) => ({
      id: `opt${String(index)}`,
      label: { default: `Option ${String(index)}` },
    }));
    const source = { ...sourceMulti, choices: manyOptions };
    const targets = Array.from({ length: 1000 }, (_, index) => target({ id: `t${String(index)}` }));

    const planned = planRequestedCopiedOptions([blockOf(source, ...targets)]);

    expect(planned.ok).toBe(false);
    // 10 targets × 1000 options use the whole budget; the 11th is the first over it.
    expect(!planned.ok && planned.issues).toEqual([
      expect.objectContaining({ kind: "fill_limit", path: COPIED_FROM(0, 11) }),
    ]);
    expect(MAX_SERVER_FILLED_OPTIONS).toBe(10_000);
  });

  test("shares one budget across fills of the same write", () => {
    const budget = { remaining: 3 };
    const blocks = [blockOf(sourceMulti, target(), target({ id: "again" }))];

    const result = fill(blocks, { budget });

    expect(!result.ok && result.issues).toEqual([
      expect.objectContaining({ kind: "fill_limit", path: COPIED_FROM(0, 2) }),
    ]);
  });

  test("the filled survey passes validation", () => {
    const survey = withSurvey((draft) => {
      const recommend = element(draft, 5, 12);
      delete recommend.choices;
    });
    const blocks = filled(survey.blocks) as TSurvey["blocks"];

    expect(issuesOf({ ...survey, blocks: fillMissingCodes(blocks, []) })).toEqual([]);
    expect(
      getCopiedOptionIds(element(survey, 0, 0), blocks[5].elements[12] as unknown as TElementRecord).size
    ).toBeGreaterThan(0);
  });
});
