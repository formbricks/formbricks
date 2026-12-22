import { answer, check, compound, entry, model, piece } from "./__mocks__/plan-checks-fixtures";
import { describe, expect, test } from "vitest";
import { SURVEY_IMPORT_MAX_NAME_CHARS } from "../limits";
import { buildGridModel } from "./model";
import {
  DocumentPlanContext,
  type TDocumentPlannedEntry,
  checkDocumentPlanResponses,
  isUnreadLine,
  mergeDocumentPlans,
} from "./plan-checks";

describe("checkDocumentPlanResponses: an answer", () => {
  test("an answer that is not a plan fails every line it was asked about", () => {
    const { plan } = check([{ refs: new Set(["R2", "R3"]), object: { questions: "none" } }]);

    expect(Object.fromEntries(plan.failures)).toEqual({ R2: ["invalid_output"], R3: ["invalid_output"] });
  });

  test("an answer naming no usable default language fails its lines, and a later one can still settle them", () => {
    const unusable = {
      ...answer(["R2"], [compound]),
      object: { ...answer([], []).object, defaultLanguage: "??" },
    };

    const { context, plan } = check([unusable, answer(["R3"], [entry("R3")])]);

    expect(plan.failures.get("R2")).toEqual(["invalid_languages"]);
    expect(plan.entries.has("R3")).toBe(true);
    expect(context.languages?.codes).toEqual(["en-US", "de-DE"]);
  });

  test("an entry that is not an entry fails its line; one with no ref is ignored", () => {
    const { plan } = check([answer(["R2"], [{ ref: "R2", kind: "openText" }, { kind: "openText" }, null])]);

    expect(Object.fromEntries(plan.failures)).toEqual({ R2: ["invalid_entry"] });
  });

  test("a line placed twice, or placed and skipped, fails; a skip's reason is cleaned", () => {
    const { plan } = check([
      answer(
        ["R2", "R3", "R4", "R5"],
        [entry("R2"), entry("R2"), entry("R3")],
        [
          { ref: "R3", reason: "Not here." },
          { ref: "R4", reason: "  A picture   choice. " },
          { ref: "R5", reason: "   " },
          { ref: "R9", reason: "Not asked." },
          { reason: "No ref." },
        ]
      ),
    ]);

    expect(Object.fromEntries(plan.failures)).toEqual({ R2: ["duplicate_ref"], R3: ["placed_and_skipped"] });
    expect(Object.fromEntries(plan.skipped)).toEqual({ R4: "A picture choice.", R5: null });
  });

  test("takes the title cell the first answer names, when the file has it", () => {
    const titled = (titleCell: string) => ({
      ...answer(["R3"], [entry("R3")]),
      object: { ...answer([], []).object, titleCell },
    });

    expect(check([titled("Z9")]).context.titleCell).toBeNull();
    expect(check([titled("B2")]).context.titleCell).toBe("B2");
  });
});

describe("language codes across calls", () => {
  const spelled = (refs: string[], codes: [string, string], questions: unknown[]) => ({
    refs: new Set(refs),
    object: { defaultLanguage: codes[0], languages: codes, titleCell: null, questions, skipped: [] },
  });
  const inCodes = (ref: string, codes: [string, string]) =>
    entry(ref, { headline: [piece(codes[0], `B${ref.slice(1)}`), piece(codes[1], `C${ref.slice(1)}`)] });

  test("reads a later call's bare code as the one settled code of that language", () => {
    // A bare "en" normalizes to en-US, which the file is not in: only the language matches.
    const settled: [string, string] = ["en-GB", "de-AT"];
    const bare: [string, string] = ["en", "de"];
    const { plan } = check([
      spelled(["R2"], settled, [inCodes("R2", settled)]),
      spelled(["R3"], bare, [inCodes("R3", bare)]),
    ]);

    expect(plan.failures.size).toBe(0);
    expect(plan.entries.get("R3")?.headline).toEqual(
      new Map([
        ["en-GB", "Anything else?"],
        ["de-AT", "Sonst noch etwas?"],
      ])
    );
  });

  test("reads a code spelled another way as the settled code it normalizes to", () => {
    // Two English codes: the language alone would not say which, the normalized code does.
    const settled: [string, string] = ["en-US", "en-GB"];
    const { plan } = check([
      spelled(["R2"], settled, [inCodes("R2", settled)]),
      spelled(["R3"], settled, [inCodes("R3", ["EN-us", "en_GB"])]),
    ]);

    expect(plan.failures.size).toBe(0);
    expect([...(plan.entries.get("R3")?.headline.keys() ?? [])]).toEqual(["en-US", "en-GB"]);
  });

  test("never reads a region code as another region's", () => {
    const settled: [string, string] = ["pt-BR", "de-DE"];
    const { plan } = check([
      spelled(["R2"], settled, [inCodes("R2", settled)]),
      spelled(["R3"], settled, [inCodes("R3", ["pt-PT", "de-DE"])]),
    ]);

    expect(plan.failures.get("R3")).toContain("unknown_language");
  });

  test("refuses a bare code two settled codes share", () => {
    const settled: [string, string] = ["en-GB", "en-AU"];
    const { plan } = check([
      spelled(["R2"], settled, [inCodes("R2", settled)]),
      spelled(["R3"], settled, [inCodes("R3", ["en", "en-AU"])]),
    ]);

    expect(plan.entries.has("R2")).toBe(true);
    expect(plan.failures.get("R3")).toContain("unknown_language");
  });
});

describe("an answer that names none of its lines", () => {
  test("fails its lines for the retry, and is counted, beside one that skipped its lines", () => {
    const { plan } = check([
      answer(["R1"], [], [{ ref: "R1", reason: "The header" }]),
      answer(["R2", "R3", "R4"], [], []),
    ]);

    expect(Object.fromEntries(plan.failures)).toEqual({
      R2: ["silent_answer"],
      R3: ["silent_answer"],
      R4: ["silent_answer"],
    });
    expect(isUnreadLine(["silent_answer"])).toBe(true);
    expect(plan.skipped.has("R1")).toBe(true);
    expect(plan.silentResponses).toBe(1);
  });

  test("is not one whose only entry fails the schema: that line goes to the retry with its reason", () => {
    const { plan } = check([answer(["R2"], [{ ref: "R2", kind: "openText" }])]);

    expect(plan.failures.get("R2")).toEqual(["invalid_entry"]);
    expect(plan.silentResponses).toBe(0);
    expect(plan.silentRefs.size).toBe(0);
  });

  test("on the retry is believed: no failure", () => {
    expect(check([answer(["R2"], [], [])], true).plan.failures.size).toBe(0);
  });

  test("asked again after a silent answer, is believed: no failure, so its lines are not unread", () => {
    const { plan } = check([{ ...answer(["R2", "R3"], [], []), askedAgain: true }]);

    expect(plan.failures.size).toBe(0);
    expect(plan.silentRefs).toEqual(new Set(["R2", "R3"]));
  });

  test("silent in the first round and again on the retry, is believed: the lines hold no question", () => {
    // Notes, or the rest of a question: what the prompt tells the model to leave out.
    const first = check([answer(["R2", "R3"], [], [])]).plan;
    const retry = check([answer(["R2", "R3"], [], [])], true).plan;

    expect(mergeDocumentPlans(first, retry, new DocumentPlanContext(model)).failures.size).toBe(0);
  });

  test("a line whose call failed stays unread when the retry is silent about it", () => {
    const first = check([{ refs: new Set(["R2"]), object: { questions: "not a plan" } }]).plan;
    const retry = check([answer(["R2"], [], [])], true).plan;

    const merged = mergeDocumentPlans(first, retry, new DocumentPlanContext(model));

    expect(merged.failures.get("R2")).toEqual(["invalid_output"]);
    expect(isUnreadLine(merged.failures.get("R2") ?? [])).toBe(true);
  });

  test("is counted across a retry", () => {
    const first = check([answer(["R2"], [], [])]).plan;
    const retry = check([answer(["R3"], [], [])], true).plan;

    expect(mergeDocumentPlans(first, retry, new DocumentPlanContext(model)).silentResponses).toBe(2);
  });

  test("is not one that names a line it was asked about", () => {
    expect(check([answer(["R2"], [entry("R2")])]).plan.silentResponses).toBe(0);
  });
});

describe("mergeDocumentPlans", () => {
  test("keeps a failure whose line only an entry that loses its cells reads", () => {
    const planned = (ref: string, cells: string[]) =>
      ({ ref, cells: new Set(cells) }) as unknown as TDocumentPlannedEntry;
    const first = { ...check([]).plan, failures: new Map([["R4", ["invalid_entry" as const]]]) };
    // R3 claims B2, which R2 already read, so the draft drops it, and with it its read of B4.
    const retry = {
      ...check([], true).plan,
      entries: new Map([
        ["R2", planned("R2", ["B2"])],
        ["R3", planned("R3", ["B2", "B4"])],
      ]),
    };

    const merged = mergeDocumentPlans(first, retry, new DocumentPlanContext(model));

    expect(merged.failures.get("R4")).toEqual(["invalid_entry"]);
  });

  test("the retry's verdicts replace the first round's failures, and its entries join the first's", () => {
    const first = check([
      answer(["R2", "R3"], [entry("R2"), entry("R3", { kind: "pictureSelection" })]),
    ]).plan;
    const retry = check([answer(["R3"], [entry("R3")])]).plan;

    const merged = mergeDocumentPlans(first, retry, new DocumentPlanContext(model));

    expect([...merged.entries.keys()]).toEqual(["R2", "R3"]);
    expect(merged.failures.size).toBe(0);
  });

  test("keeps the first round's failure for a line the retry leaves out, so the report still names it", () => {
    const first = check([
      answer(["R2", "R3"], [entry("R2"), entry("R3", { kind: "pictureSelection" })]),
    ]).plan;
    // Asked about R3 again, the retry says nothing about it.
    const retry = check([answer(["R3"], [])], true).plan;

    const merged = mergeDocumentPlans(first, retry, new DocumentPlanContext(model));

    expect(first.failures.has("R3")).toBe(true);
    expect(merged.failures.get("R3")).toEqual(first.failures.get("R3"));
    expect(merged.entries.has("R3")).toBe(false);
  });

  test("keeps no failure for a line whose whole first-round call failed, and the retry rightly names nowhere", () => {
    // The first answer is unreadable, so every line it was asked about failed with the call.
    const first = check([
      // Not a plan at all: what a model sends when it ignores the schema.
      { refs: new Set(["R1", "R2", "R3"]), object: { questions: "unreadable" } },
    ]).plan;
    // The retry places Q1 and leaves the header and Q2's line out.
    const retry = check([answer(["R1", "R2", "R3"], [entry("R2")])], true).plan;

    const merged = mergeDocumentPlans(first, retry, new DocumentPlanContext(model));

    expect(first.failures.get("R1")).toEqual(["invalid_output"]);
    expect(merged.failures.size).toBe(0);
  });

  test("keeps a whole-call failure when the retry answers but names none of its lines: still unread", () => {
    const first = check([{ refs: new Set(["R1", "R2", "R3"]), object: { questions: "unreadable" } }]).plan;
    // A valid answer that places, skips and reads nothing: no evidence the lines were read.
    const retry = check([answer(["R1", "R2", "R3"], [])], true).plan;

    const merged = mergeDocumentPlans(first, retry, new DocumentPlanContext(model));

    expect([...merged.failures.keys()].sort()).toEqual(["R1", "R2", "R3"]);
    expect([...merged.failures.values()].every(isUnreadLine)).toBe(true);
  });

  test("keeps no failure for a line the retry placed as part of another question", () => {
    const first = check([
      answer(["R2", "R3"], [entry("R2"), entry("R3", { kind: "pictureSelection" })]),
    ]).plan;
    // The retry reads R3's texts as Q1's subheader, and names R3 nowhere itself.
    const retry = check([answer(["R3"], [])], true).plan;
    const absorbing = check([
      answer(["R2"], [entry("R2", { subheader: [piece("en", "B3"), piece("de", "C3")] })]),
    ]).plan;

    const merged = mergeDocumentPlans(
      { ...first, entries: absorbing.entries },
      retry,
      new DocumentPlanContext(model)
    );

    expect(first.failures.has("R3")).toBe(true);
    expect(merged.failures.has("R3")).toBe(false);
  });
});

describe("labels from the file", () => {
  test("are cut to the import's name cap before they name a block or a report line", () => {
    const long = "S".repeat(SURVEY_IMPORT_MAX_NAME_CHARS + 40);
    const context = new DocumentPlanContext(buildGridModel("csv", [["Question", long]]));
    const plan = checkDocumentPlanResponses(
      context,
      [answer(["R1"], [entry("R1", { idCell: "B1", headline: [piece("en", "A1")] })])],
      { retry: false }
    );

    expect(plan.entries.get("R1")?.label).toHaveLength(SURVEY_IMPORT_MAX_NAME_CHARS);
  });
});
