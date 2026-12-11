import { describe, expect, test } from "vitest";
import { getCopiedOptionIds } from "./copied-options";
import {
  MAX_SERVER_FILLED_BYTES,
  MAX_SERVER_FILLED_OPTIONS,
  type TFillCopiedOptionsSettings,
  applyCopiedOptionsPlan,
  jsonByteLength,
  planRequestedCopiedOptions,
} from "./copied-options-fill";
import { fillMissingCodes } from "./fill-missing-codes";
import {
  COPIED_FROM,
  type TElementRecord,
  element,
  issuesOf,
  nextId,
  pickedIn,
  sourceMulti,
  withSurvey,
} from "./test-fixtures/copied-options-fixtures";
import type { TSurvey } from "./types";

/**
 * The copies a write asks the server to write for the caller (ENG-7264), as a plan and a build. The
 * copying itself is covered by `copied-options.test.ts`; this file covers the fill: which questions it
 * fills, what it refuses, and the budget the write shares with `rowsShownIf`.
 */

describe("filling requested copies (ENG-7264)", () => {
  /** The v3 request's own per-array cap (`V3_REQUEST_ARRAY_MAX_ITEMS`); `server-fill.ts` passes it. */
  const MAX_OPTIONS_PER_QUESTION = 1000;
  const blockOf = (...elements: unknown[]) => ({ id: "blk", name: "Page", elements });
  const target = (extra: Record<string, unknown> = {}) => ({
    id: "fav_brand",
    type: "multipleChoiceSingle",
    optionsCopiedFrom: "brands",
    ...extra,
  });
  const fill = (
    blocks: unknown[],
    settings: Omit<Partial<TFillCopiedOptionsSettings>, "maxChoicesPerElement"> = {}
  ) => {
    const planned = planRequestedCopiedOptions(blocks, {
      maxChoicesPerElement: MAX_OPTIONS_PER_QUESTION,
      ...settings,
    });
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

  test("leaves a question that sends only the reserved options exactly as sent", () => {
    const none = { id: "none", label: { default: "None of these" } };
    const blocks = [blockOf(sourceMulti, target({ choices: [none] }))];

    expect(filled(blocks)).toEqual(blocks);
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

  test("says an id is missing when the source's options carry none (ENG-7264)", () => {
    const idless = [{ label: { default: "A" } }, { label: { default: "B" } }];
    const result = fill([blockOf({ ...sourceMulti, choices: idless }, target())]);

    expect(!result.ok && result.issues[0].reason).toContain("no options with an id");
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

    // Bytes unbounded, so the item count is what is under test.
    const planned = planRequestedCopiedOptions([blockOf(source, ...targets)], {
      maxChoicesPerElement: MAX_OPTIONS_PER_QUESTION,
      budget: { remaining: MAX_SERVER_FILLED_OPTIONS, remainingBytes: Number.MAX_SAFE_INTEGER },
    });

    expect(planned.ok).toBe(false);
    // 10 targets × 1000 options use the whole budget; the 11th is the first over it.
    expect(!planned.ok && planned.issues).toEqual([
      expect.objectContaining({ kind: "fill_limit", path: COPIED_FROM(0, 11) }),
    ]);
    expect(MAX_SERVER_FILLED_OPTIONS).toBe(10_000);
  });

  test("shares one budget across fills of the same write", () => {
    const budget = { remaining: 3, remainingBytes: MAX_SERVER_FILLED_BYTES };
    const blocks = [blockOf(sourceMulti, target(), target({ id: "again" }))];

    const result = fill(blocks, { budget });

    expect(!result.ok && result.issues).toEqual([
      expect.objectContaining({ kind: "fill_limit", path: COPIED_FROM(0, 2) }),
    ]);
  });

  test("refuses a question whose copies would take it past the request's per-array cap", () => {
    const sourceWith = (length: number) => ({
      ...sourceMulti,
      choices: Array.from({ length }, (_, index) => ({
        id: `opt${String(index)}`,
        label: { default: "Brand" },
      })),
    });

    // A later PATCH echoing the question sends every copy back: past the cap, it could not.
    const over = fill([blockOf(sourceWith(MAX_OPTIONS_PER_QUESTION + 1), target())]);
    expect(!over.ok && over.issues).toEqual([
      expect.objectContaining({ kind: "fill_limit", path: COPIED_FROM(0, 1) }),
    ]);
    expect(!over.ok && over.issues[0].message).toContain(String(MAX_OPTIONS_PER_QUESTION));

    const atCap = fill([blockOf(sourceWith(MAX_OPTIONS_PER_QUESTION), target())]);
    expect(atCap.ok).toBe(true);
    expect(!atCap.ok || choicesOf(atCap.blocks, 0, 1)?.length).toBe(MAX_OPTIONS_PER_QUESTION);
  });

  test("refuses copies whose text passes the byte budget, however few options they are", () => {
    const huge = {
      ...sourceMulti,
      choices: [{ id: "acme", label: { default: "x".repeat(5000) } }],
    };
    const budget = { remaining: MAX_SERVER_FILLED_OPTIONS, remainingBytes: 4000 };

    const result = fill([blockOf(huge, target())], { budget });

    expect(!result.ok && result.issues).toEqual([
      expect.objectContaining({ kind: "fill_limit", path: COPIED_FROM(0, 1) }),
    ]);
    expect(!result.ok && result.issues[0].message).toContain("2 MiB");
  });

  test("counts a duplicated question id once, as the build does, so it cannot undercount the budget", () => {
    // The first `a` holds six options; a second element with id `a` copies one. The build resolves `a`
    // to the first, so the two followers copy six each, not one (ENG-7264 security review).
    const wide = {
      id: "a",
      type: "multipleChoiceMulti",
      choices: Array.from({ length: 6 }, (_, index) => ({
        id: `a${String(index)}`,
        label: { default: "A" },
      })),
    };
    const narrow = {
      id: "b",
      type: "multipleChoiceSingle",
      choices: [{ id: "b1", label: { default: "B" } }],
    };
    const duplicate = { ...target({ id: "a", optionsCopiedFrom: "b" }) };
    const follower = (id: string) => target({ id, optionsCopiedFrom: "a" });
    const budget = { remaining: 8, remainingBytes: MAX_SERVER_FILLED_BYTES };

    const planned = planRequestedCopiedOptions(
      [blockOf(wide, narrow, duplicate, follower("c"), follower("d"))],
      {
        maxChoicesPerElement: MAX_OPTIONS_PER_QUESTION,
        budget,
      }
    );

    // 6 (a) + 1 (duplicate) + 6 (c) + 6 (d) = 19: the third fill is the one past a budget of 8.
    expect(planned.ok).toBe(false);
    expect(!planned.ok && planned.issues).toEqual([
      expect.objectContaining({ kind: "fill_limit", path: COPIED_FROM(0, 4) }),
    ]);
  });

  test("charges an option id its copy repeats as it serializes, escape characters included", () => {
    // 400 U+0001 characters become 2,400 in JSON each time they appear (six per character); charging
    // the raw length would let the copies pass a budget their stored form is past (ENG-7264 security review).
    const controlId = "\u0001".repeat(400);
    const source = {
      id: "brands",
      type: "multipleChoiceMulti",
      choices: [{ id: controlId, label: { default: "X" } }],
    };
    const budget = { remaining: 10, remainingBytes: 4_000 };

    const planned = planRequestedCopiedOptions([blockOf(source, target())], {
      maxChoicesPerElement: MAX_OPTIONS_PER_QUESTION,
      budget,
    });

    expect(planned.ok).toBe(false);
    expect(!planned.ok && planned.issues[0]).toMatchObject({ kind: "fill_limit", path: COPIED_FROM(0, 1) });
  });

  test("charges a source element id its copies repeat as it serializes, escape characters included", () => {
    // 400 U+0002 characters become 2,400 in JSON per copy; a raw-length charge would pass this budget.
    const controlSourceId = "\u0002".repeat(400);
    const source = {
      id: controlSourceId,
      type: "multipleChoiceMulti",
      choices: [{ id: "acme", label: { default: "Acme" } }],
    };
    const budget = { remaining: 10, remainingBytes: 1_500 };

    const planned = planRequestedCopiedOptions(
      [blockOf(source, target({ optionsCopiedFrom: controlSourceId }))],
      { maxChoicesPerElement: MAX_OPTIONS_PER_QUESTION, budget }
    );

    expect(planned.ok).toBe(false);
    expect(!planned.ok && planned.issues[0]).toMatchObject({ kind: "fill_limit", path: COPIED_FROM(0, 1) });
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

  test("reads only the fields copying needs from the source, not its other keys, once per copy", () => {
    // A source carrying many unrelated keys, copied by many questions: each copy must not walk them.
    let enumerations = 0;
    const source = new Proxy(
      { ...sourceMulti },
      {
        ownKeys(target) {
          enumerations += 1;
          return Reflect.ownKeys(target);
        },
      }
    );
    const targets = Array.from({ length: 20 }, (_, index) => target({ id: `t${String(index)}` }));

    const result = fill([blockOf(source, ...targets)]);

    expect(result.ok).toBe(true);
    expect(enumerations).toBeLessThan(targets.length);
  });
});

describe("jsonByteLength", () => {
  test("counts the UTF-8 of the JSON, as stored", () => {
    for (const value of [
      "plain",
      "naïve",
      "日本語",
      "emoji 😀",
      { label: { default: "Ünïcödé 😀" } },
      'quo"te\n',
      // Byte-width boundaries, and lone or reversed surrogates (JSON.stringify escapes those).
      "\u007f",
      "\u0080",
      "\u07ff",
      "\u0800",
      "\uffff",
      "\ud800",
      "\udc00",
      "\udc00\ud800",
      "😀\ud83d",
    ]) {
      expect(jsonByteLength(value)).toBe(new TextEncoder().encode(JSON.stringify(value)).length);
    }
  });
});
