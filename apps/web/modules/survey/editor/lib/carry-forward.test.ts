import { describe, expect, test } from "vitest";
import {
  applyCopiedOptionsPlan,
  planRequestedCopiedOptions,
} from "@formbricks/types/surveys/copied-options-fill";
import { type TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { withFilledCodes } from "./blocks";
import {
  getCarriedOptionIds,
  getCarryForwardSources,
  getCarryForwardUpdate,
  syncCarriedForwardOptions,
} from "./carry-forward";
import { findOptionUse } from "./utils";

/**
 * Carry forward (ENG-7427): C2 carries forward the brands picked in C1. The carried options are C1's,
 * kept in sync, each shown only if it was picked in C1; C2's own options follow them.
 */

const option = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: { default: label },
  ...extra,
});

const c1 = {
  id: "c1",
  type: TSurveyElementTypeEnum.MultipleChoiceMulti,
  headline: { default: "Which brands do you know?" },
  required: false,
  choices: [option("acme", "Acme"), option("globex", "Globex"), option("other", "Other")],
};

const c2 = {
  id: "c2",
  type: TSurveyElementTypeEnum.MultipleChoiceSingle,
  headline: { default: "Which is your favourite?" },
  required: false,
  choices: [option("own", "Something else"), option("none", "None of these")],
};

const survey = (elements: object[], status = "draft"): TSurvey =>
  ({
    id: "s",
    status,
    blocks: elements.map((element, index) => ({
      id: `b${index}`,
      name: `Block ${index}`,
      elements: [element],
    })),
  }) as unknown as TSurvey;

const idCounter = () => {
  let n = 0;
  return () => `id${String(++n)}`;
};

const carried = (s: TSurvey, element: object) =>
  getCarryForwardUpdate(s, element as TSurveyElement, "c1", idCounter());

describe("getCarryForwardSources", () => {
  test("earlier single selects, multi selects and rankings with options to carry", () => {
    const open = { id: "open", type: "openText", headline: { default: "Why?" }, required: false };
    const onlyOther = { ...c1, id: "onlyOther", choices: [option("other", "Other")] };
    const later = { ...c1, id: "later" };
    const s = survey([c1, open, onlyOther, c2, later]);
    expect(getCarryForwardSources(s, "c2").map((element) => element.id)).toEqual(["c1"]);
  });
});

describe("getCarryForwardUpdate", () => {
  test("turning it on puts C1's options first, each shown only if picked in C1, and C2's own below", () => {
    const update = carried(survey([c1, c2]), c2);
    expect(update.optionsCopiedFrom).toBe("c1");
    expect(update.choices?.map((choice) => choice.id)).toEqual(["acme", "globex", "own", "none"]);
    expect(update.choices?.[0].showIf?.conditions[0]).toMatchObject({
      leftOperand: { type: "element", value: "c1" },
      operator: "includesOneOf",
      rightOperand: { type: "static", value: ["acme"] },
    });
  });

  test("drops an own option of a draft that has the text of a carried one", () => {
    const withAcme = { ...c2, choices: [option("myAcme", "acme "), ...c2.choices] };
    const update = carried(survey([c1, withAcme]), withAcme);
    expect(update.choices?.map((choice) => choice.id)).toEqual(["acme", "globex", "own", "none"]);
  });

  test("C2's own options give up a code a carried option brings, and get the next free one", () => {
    const coded = (element: typeof c1 | typeof c2, codes: string[]) => ({
      ...element,
      choices: element.choices.map((choice, index) => ({ ...choice, code: codes[index] })),
    });
    const codedC1 = coded(c1, ["1", "2", "3"]);
    const codedC2 = coded(c2, ["1", "2"]);
    const s = survey([codedC1, codedC2]);
    const on = { ...codedC2, ...carried(s, codedC2) };
    const filled = withFilledCodes(survey([codedC1, on]));
    const choices = (filled.blocks[1].elements[0] as typeof c2).choices as { id: string; code?: string }[];
    expect(choices.map((choice) => [choice.id, choice.code])).toEqual([
      ["acme", "1"],
      ["globex", "2"],
      ["own", "4"],
      ["none", "5"],
    ]);
  });

  test("turning it off keeps the options as C2's own, shown always", () => {
    const s = survey([c1, c2]);
    const on = { ...c2, ...carried(s, c2) };
    const off = getCarryForwardUpdate(survey([c1, on]), on as TSurveyElement, undefined, idCounter());
    expect(off).toHaveProperty("optionsCopiedFrom", undefined);
    expect(off.choices?.map((choice) => choice.id)).toEqual(["acme", "globex", "own", "none"]);
    expect(off.choices?.every((choice) => choice.showIf === undefined)).toBe(true);
  });
});

describe("getCarriedOptionIds", () => {
  test("the options C2 carries from C1, not its own", () => {
    const on = { ...c2, ...carried(survey([c1, c2]), c2) };
    expect([...getCarriedOptionIds(survey([c1, on]), on as TSurveyElement)]).toEqual(["acme", "globex"]);
    expect(getCarriedOptionIds(survey([c1, c2]), c2 as unknown as TSurveyElement).size).toBe(0);
  });
});

describe("syncCarriedForwardOptions", () => {
  const linked = () => {
    const on = { ...c2, ...carried(survey([c1, c2]), c2) };
    return structuredClone(survey([c1, on]));
  };

  test("returns the survey itself when nothing changed", () => {
    const s = linked();
    expect(syncCarriedForwardOptions(s, idCounter())).toBe(s);
  });

  test("follows an option added to, renamed in and removed from C1", () => {
    const s = linked();
    const source = s.blocks[0].elements[0] as unknown as typeof c1;
    source.choices = [option("acme", "Acme Inc."), option("initech", "Initech"), option("other", "Other")];
    const synced = syncCarriedForwardOptions(s, idCounter());
    const target = synced.blocks[1].elements[0] as unknown as typeof c2;
    expect(target.choices.map((choice) => [choice.id, choice.label.default])).toEqual([
      ["acme", "Acme Inc."],
      ["initech", "Initech"],
      ["own", "Something else"],
      ["none", "None of these"],
    ]);
  });

  test("keeps an option removed from C1 on a published survey, where launch options stay", () => {
    const s = { ...linked(), status: "inProgress" } as TSurvey;
    const source = s.blocks[0].elements[0] as unknown as typeof c1;
    source.choices = [option("acme", "Acme"), option("other", "Other")];
    const target = syncCarriedForwardOptions(s, idCounter()).blocks[1].elements[0] as unknown as typeof c2;
    expect(target.choices.map((choice) => choice.id)).toEqual(["acme", "globex", "own", "none"]);
  });

  test("keeps the Hidden flag of a carried option", () => {
    const s = linked();
    const target = s.blocks[1].elements[0] as unknown as { choices: { id: string; hidden?: boolean }[] };
    target.choices[1].hidden = true;
    (s.blocks[0].elements[0] as unknown as typeof c1).choices[0].label.default = "Acme Inc.";
    const synced = syncCarriedForwardOptions(s, idCounter()).blocks[1].elements[0] as unknown as {
      choices: { id: string; hidden?: boolean }[];
    };
    expect(synced.choices[1]).toMatchObject({ id: "globex", hidden: true });
  });

  test("settles a chain: C3 carries from C2, which carries from C1", () => {
    const s = linked();
    const c3 = { ...c2, id: "c3", optionsCopiedFrom: "c2", choices: [option("x", "X"), option("y", "Y")] };
    const chained = structuredClone(survey([...s.blocks.map((block) => block.elements[0]), c3]));
    (chained.blocks[0].elements[0] as unknown as typeof c1).choices.unshift(option("initech", "Initech"));
    const synced = syncCarriedForwardOptions(chained, idCounter());
    const last = synced.blocks[2].elements[0] as unknown as typeof c2;
    expect(last.choices.map((choice) => choice.id)).toEqual(["initech", "acme", "globex", "own", "x", "y"]);
  });

  test("settles a long chain inside one block: Q4 from Q3 from Q2 from C1", () => {
    const s = linked();
    const q2 = { ...s.blocks[1].elements[0], id: "q2" };
    const q3 = { ...c2, id: "q3", optionsCopiedFrom: "q2", choices: [] };
    const q4 = { ...c2, id: "q4", optionsCopiedFrom: "q3", choices: [] };
    const oneBlock = structuredClone({
      ...s,
      blocks: [{ id: "b0", name: "Block 0", elements: [s.blocks[0].elements[0], q2, q3, q4] }],
    }) as TSurvey;
    const settled = structuredClone(syncCarriedForwardOptions(oneBlock, idCounter()));
    (settled.blocks[0].elements[0] as unknown as typeof c1).choices[0].label = { default: "Acme Inc." };
    const synced = syncCarriedForwardOptions(settled, idCounter());
    const acmeLabels = synced.blocks[0].elements.map(
      (element) =>
        (element as unknown as typeof c1).choices.find((choice) => choice.id === "acme")?.label.default
    );
    expect(acmeLabels).toEqual(["Acme Inc.", "Acme Inc.", "Acme Inc.", "Acme Inc."]);
  });

  test("leaves a question alone whose source is missing or below it", () => {
    const s = survey([{ ...c2, optionsCopiedFrom: "gone" }]);
    expect(syncCarriedForwardOptions(s, idCounter())).toBe(s);
  });
});

describe("removing an option of C1", () => {
  test("is not stopped by its carried copy in C2, but is by any other show-if on it", () => {
    const on = { ...c2, ...carried(survey([c1, c2]), c2) };
    expect(findOptionUse(survey([c1, on]), "c1", "acme")).toBeNull();

    const pickedAcme = (on.choices?.[0] as { showIf?: unknown } | undefined)?.showIf;
    const c3 = { ...c2, id: "c3", choices: [option("x", "X", { showIf: pickedAcme })] };
    expect(findOptionUse(survey([c1, on, c3]), "c1", "acme")).toEqual({ kind: "showIf", elementIndex: 2 });
  });
});

describe("copies the server fills (ENG-7264) are already in sync", () => {
  // The v3 API writes the copies of a question that names `optionsCopiedFrom` and sends no `choices`.
  // The editor then re-syncs every carried-forward question when a survey opens: if that rewrote what the
  // server wrote, opening an API-written survey would silently change it.
  const filledSurvey = (type: string, withOwnOther: boolean) => {
    const target = {
      id: "c2",
      type,
      headline: { default: "Pick one" },
      required: false,
      optionsCopiedFrom: "c1",
    };
    const blocks = survey([
      { ...c1, choices: [option("acme", "Acme"), option("globex", "Globex")] },
      target,
    ]).blocks;
    const planned = planRequestedCopiedOptions(blocks, { maxChoicesPerElement: 1000 });
    if (!planned.ok) throw new Error("expected a plan");
    const filled = applyCopiedOptionsPlan(blocks, planned.plan, idCounter()) as TSurvey["blocks"];
    const copies = (filled[1].elements[0] as unknown as { choices: { id: string }[] }).choices;
    expect(copies.map((choice) => choice.id)).toEqual(["acme", "globex"]);
    if (withOwnOther) {
      // A person adds the question's own "Other" after the copies.
      const element = filled[1].elements[0] as unknown as { choices: object[] };
      element.choices = [...element.choices, option("other", "Other")];
    }
    return { ...survey([]), blocks: filled };
  };

  test.each(["multipleChoiceSingle", "multipleChoiceMulti", "ranking"])(
    "%s: syncing the filled copies changes nothing",
    (type) => {
      for (const withOwnOther of [false, true]) {
        const s = filledSurvey(type, withOwnOther);
        expect(syncCarriedForwardOptions(s, idCounter())).toBe(s);
      }
    }
  );
});
