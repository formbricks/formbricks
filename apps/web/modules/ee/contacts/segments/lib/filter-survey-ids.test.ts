import { describe, expect, test } from "vitest";
import type { TBaseFilter, TBaseFilters } from "@formbricks/types/segment";
import {
  collectAddedFilterSurveyIds,
  collectChangedFilterSurveyIds,
  collectSegmentFilterSurveyIds,
  findBlockedHiddenFilterIds,
  findUnchangedSurveyFilterIds,
  redactSegmentFilterSurveyIds,
  restoreHiddenSurveyIds,
  stripHiddenSurveyCounts,
} from "./filter-survey-ids";

const interaction = (
  id: string,
  surveyIds: string[],
  terms: { operator?: string; scope?: string; within?: { amount: number; unit: string } | null } = {}
): TBaseFilter =>
  ({
    id,
    connector: null,
    resource: {
      id: `${id}-resource`,
      root: { type: "surveyInteraction" },
      qualifier: { operator: terms.operator ?? "haveNotSeen" },
      value: {
        surveyScope: terms.scope ?? "specific",
        surveyIds,
        within: terms.within === undefined ? null : terms.within,
      },
    },
  }) as unknown as TBaseFilter;

const surveyIdsOf = (filters: TBaseFilters): string[][] =>
  filters.map((filter) =>
    Array.isArray(filter.resource)
      ? surveyIdsOf(filter.resource).flat()
      : (filter.resource as unknown as { value: { surveyIds: string[] } }).value.surveyIds
  );

describe("restoreHiddenSurveyIds", () => {
  const visible = new Set(["visible"]);

  test("an editor's save of the redacted tree keeps the ids it could not see", () => {
    const stored = [interaction("f1", ["visible", "hidden"])];
    const saved = redactSegmentFilterSurveyIds(stored, visible);
    expect(surveyIdsOf(saved)).toEqual([["visible"]]);
    expect(surveyIdsOf(restoreHiddenSurveyIds(saved, stored, visible))).toEqual([["visible", "hidden"]]);
  });

  test("hidden ids go back inside nested groups, into the filter they came from", () => {
    const stored: TBaseFilters = [
      interaction("f1", ["visible"]),
      { id: "g1", connector: "and", resource: [interaction("f2", ["hidden"])] },
    ];
    const saved = redactSegmentFilterSurveyIds(stored, visible);
    expect(surveyIdsOf(restoreHiddenSurveyIds(saved, stored, visible))).toEqual([["visible"], ["hidden"]]);
  });

  test("a filter the editor removed takes its hidden ids with it", () => {
    const stored = [interaction("f1", ["hidden"]), interaction("f2", ["visible"])];
    const saved = [interaction("f2", ["visible"])];
    expect(surveyIdsOf(restoreHiddenSurveyIds(saved, stored, visible))).toEqual([["visible"]]);
  });

  test("removing a visible id changes the filter, so its hidden id is not restored (ENG-6955)", () => {
    const stored = [interaction("f1", ["visible", "hidden"])];
    const saved = [interaction("f1", [])];
    expect(surveyIdsOf(restoreHiddenSurveyIds(saved, stored, visible))).toEqual([[]]);
    // ENG-7539: the rule is locked as a whole, so the write is refused.
    expect(findBlockedHiddenFilterIds(saved, stored, visible)).toEqual(["f1"]);
  });
});

describe("a hidden id is carried over only by an unchanged filter (ENG-6955)", () => {
  const visible = new Set(["visible"]);
  const days30 = { within: { amount: 30, unit: "days" } };
  const stored = [interaction("f1", ["visible", "hidden"], days30)];
  const redacted = (terms: Parameters<typeof interaction>[2], ids = ["visible"]) => [
    interaction("f1", ids, terms),
  ];
  const group = (id: string, ...children: TBaseFilter[]): TBaseFilter =>
    ({ id, connector: "and", resource: children }) as unknown as TBaseFilter;

  test("an unchanged filter keeps its hidden id on restore", () => {
    const saved = redacted(days30);
    expect([...findUnchangedSurveyFilterIds(saved, stored, visible)]).toEqual(["f1"]);
    expect(surveyIdsOf(restoreHiddenSurveyIds(saved, stored, visible))).toEqual([["visible", "hidden"]]);
    expect(findBlockedHiddenFilterIds(saved, stored, visible)).toEqual([]);
  });

  test.each([
    ["operator", { operator: "haveCompleted", ...days30 }],
    ["scope", { scope: "any", ...days30 }],
    ["within amount", { within: { amount: 7, unit: "days" } }],
    ["within unit", { within: { amount: 30, unit: "hours" } }],
    ["within null", { within: null }],
  ])("a changed %s does not restore the hidden id", (_name, terms) => {
    const saved = redacted(terms);
    expect(findUnchangedSurveyFilterIds(saved, stored, visible).size).toBe(0);
    expect(surveyIdsOf(restoreHiddenSurveyIds(saved, stored, visible))).toEqual([["visible"]]);
    // ENG-7539: a locked rule's operator, scope and `within` can't change, so every one is refused.
    expect(findBlockedHiddenFilterIds(saved, stored, visible)).toEqual(["f1"]);
  });

  test("a stored within of null only matches a missing one", () => {
    const nullWithin = [interaction("f1", ["visible", "hidden"], { within: null })];
    expect(findUnchangedSurveyFilterIds(redacted({ within: null }), nullWithin, visible).size).toBe(1);
    expect(findUnchangedSurveyFilterIds(redacted(days30), nullWithin, visible).size).toBe(0);
  });

  test("adding or removing a visible survey is a change, so a hidden id cannot be isolated", () => {
    const stored2 = [interaction("f1", ["v1", "v2", "hidden"], days30)];
    const seen = new Set(["v1", "v2", "v3"]);
    for (const ids of [["v1"], ["v1", "v2", "v3"], ["v3", "v2"]]) {
      const saved = [interaction("f1", ids, days30)];
      expect(findUnchangedSurveyFilterIds(saved, stored2, seen).size).toBe(0);
      expect(findBlockedHiddenFilterIds(saved, stored2, seen)).toEqual(["f1"]);
      expect(surveyIdsOf(restoreHiddenSurveyIds(saved, stored2, seen))).toEqual([ids]);
    }
    // The same set in another order is unchanged.
    expect(findUnchangedSurveyFilterIds([interaction("f1", ["v2", "v1"], days30)], stored2, seen).size).toBe(
      1
    );
  });

  test("a rule sent back with its hidden id still in it is unchanged; any other id that differs is a change", () => {
    expect([...findUnchangedSurveyFilterIds(stored, stored, visible)]).toEqual(["f1"]);
    // An id whose visibility only the incoming tree knows is not ignored.
    const extra = [interaction("f1", ["visible", "hidden", "other-hidden"], days30)];
    expect(findUnchangedSurveyFilterIds(extra, stored, visible).size).toBe(0);
    expect(findBlockedHiddenFilterIds(extra, stored, visible)).toEqual(["f1"]);
  });

  // CodeRabbit 4928619088: stored [A, H] read as [A]; a new visible survey B sent as [A, B] is a change.
  test("a visible survey added next to a hidden one is a change, not restored as [A, B, H]", () => {
    const storedAH = [interaction("f1", ["A", "H"], days30)];
    const sent = [interaction("f1", ["A", "B"], days30)];
    const seen = new Set(["A"]);
    expect(findUnchangedSurveyFilterIds(sent, storedAH, seen).size).toBe(0);
    expect(findBlockedHiddenFilterIds(sent, storedAH, seen)).toEqual(["f1"]);
    expect(surveyIdsOf(restoreHiddenSurveyIds(sent, storedAH, seen))).toEqual([["A", "B"]]);
  });

  test("without a visible set the whole stored id set must match", () => {
    expect(findUnchangedSurveyFilterIds(stored, stored).size).toBe(1);
    expect(findUnchangedSurveyFilterIds(redacted(days30), stored).size).toBe(0);
  });

  test("a filter id duplicated in the incoming tree copies the hidden id nowhere", () => {
    const saved = [interaction("f1", ["visible"], days30), interaction("f1", ["visible"], days30)];
    expect(findUnchangedSurveyFilterIds(saved, stored, visible).size).toBe(0);
    expect(surveyIdsOf(restoreHiddenSurveyIds(saved, stored, visible))).toEqual([["visible"], ["visible"]]);
    expect(findBlockedHiddenFilterIds(saved, stored, visible)).toEqual(["f1"]);
  });

  test("a filter id that appears twice in the stored tree is never unchanged", () => {
    const dup = [interaction("f1", ["visible", "hidden"], days30), interaction("f1", ["x"], days30)];
    expect(findUnchangedSurveyFilterIds([interaction("f1", ["visible"], days30)], dup, visible).size).toBe(0);
  });

  test("a removed filter blocks nothing", () => {
    expect(findBlockedHiddenFilterIds([], stored, visible)).toEqual([]);
  });

  test.each([
    ["became a group", () => [group("f1")]],
    [
      "changed type",
      () => [
        {
          id: "f1",
          connector: null,
          resource: {
            id: "r",
            root: { type: "attribute", contactAttributeKey: "k" },
            value: "x",
            qualifier: { operator: "equals" },
          },
        } as unknown as TBaseFilter,
      ],
    ],
  ])("a filter that %s is a removal: blocked on neither path, ids dropped", (_, build) => {
    const saved = build();
    expect(findUnchangedSurveyFilterIds(saved, stored, visible).size).toBe(0);
    expect(findBlockedHiddenFilterIds(saved, stored, visible)).toEqual([]);
    expect(collectChangedFilterSurveyIds(saved, new Set())).toEqual([]);
  });

  test("a filter nested in a group is matched by id", () => {
    const nestedStored = [group("g1", interaction("f1", ["visible", "hidden"], days30))];
    const same = [group("g1", interaction("f1", ["visible"], days30))];
    expect([...findUnchangedSurveyFilterIds(same, nestedStored, visible)]).toEqual(["f1"]);
    expect(surveyIdsOf(restoreHiddenSurveyIds(same, nestedStored, visible))).toEqual([["visible", "hidden"]]);
    const edited = [group("g1", interaction("f1", ["visible"], { operator: "haveCompleted", ...days30 }))];
    expect(findBlockedHiddenFilterIds(edited, nestedStored, visible)).toEqual(["f1"]);
  });

  test("moving an unchanged filter into or out of a group keeps it unchanged (position is not compared)", () => {
    const moved = [group("g1", interaction("f1", ["visible"], days30))];
    expect([...findUnchangedSurveyFilterIds(moved, stored, visible)]).toEqual(["f1"]);
    const nestedStored = [group("g1", interaction("f1", ["visible", "hidden"], days30))];
    expect([...findUnchangedSurveyFilterIds(redacted(days30), nestedStored, visible)]).toEqual(["f1"]);
  });

  test("a malformed survey id list on either side never counts as unchanged, and does not throw", () => {
    const malformed = (ids: unknown) => [interaction("f1", ids as string[], days30)];
    expect(findUnchangedSurveyFilterIds(malformed({}), stored, visible).size).toBe(0);
    expect(findUnchangedSurveyFilterIds(malformed({}), stored).size).toBe(0);
    expect(findUnchangedSurveyFilterIds(redacted(days30), malformed("hidden"), visible).size).toBe(0);
    expect(collectChangedFilterSurveyIds(malformed({}), new Set())).toEqual([]);
  });

  test("collectChangedFilterSurveyIds names the ids of changed specific filters only", () => {
    const incoming = [
      interaction("f1", ["a"], days30),
      interaction("f2", ["b"], days30),
      interaction("f3", ["c"], { scope: "any", ...days30 }),
    ];
    expect(collectChangedFilterSurveyIds(incoming, new Set(["f1"]))).toEqual(["b"]);
  });
});

describe("redaction for a viewer (ENG-7539)", () => {
  const visible = new Set(["visible"]);

  test("counts the hidden ids of each rule only when asked, and leaves fully visible rules alone", () => {
    const stored: TBaseFilters = [
      interaction("f1", ["visible", "hidden-1", "hidden-2"]),
      { id: "g1", connector: "and", resource: [interaction("f2", ["hidden-3"])] },
      interaction("f3", ["visible"]),
    ];
    const counted = redactSegmentFilterSurveyIds(stored, visible, { countHidden: true });
    const valueOf = (filter: TBaseFilter) =>
      (filter.resource as unknown as { value: { surveyIds: string[]; hiddenSurveyCount?: number } }).value;
    expect(valueOf(counted[0])).toMatchObject({ surveyIds: ["visible"], hiddenSurveyCount: 2 });
    expect(valueOf((counted[1].resource as TBaseFilters)[0])).toMatchObject({
      surveyIds: [],
      hiddenSurveyCount: 1,
    });
    expect(valueOf(counted[2])).not.toHaveProperty("hiddenSurveyCount");
    // The v3 read model has no such field.
    expect(valueOf(redactSegmentFilterSurveyIds(stored, visible)[0])).not.toHaveProperty("hiddenSurveyCount");
  });

  test("a locked rule sent back as read restores its hidden ids, without the count", () => {
    const stored = [interaction("f1", ["hidden-1", "hidden-2"])];
    const saved = stripHiddenSurveyCounts(
      redactSegmentFilterSurveyIds(stored, visible, { countHidden: true })
    );
    expect(saved[0].resource).not.toHaveProperty("value.hiddenSurveyCount");
    expect(surveyIdsOf(restoreHiddenSurveyIds(saved, stored, visible))).toEqual([["hidden-1", "hidden-2"]]);
  });

  test("half-built draft nodes are read without throwing", () => {
    const draft = [
      null,
      { id: "x", connector: null },
      { id: "y", connector: null, resource: { root: { type: "surveyInteraction" }, value: {} } },
      interaction("f1", ["hidden"]),
    ] as unknown as TBaseFilters;
    expect(collectSegmentFilterSurveyIds(draft)).toEqual(["hidden"]);
    expect(() => redactSegmentFilterSurveyIds(draft, visible, { countHidden: true })).not.toThrow();
    expect(() => restoreHiddenSurveyIds(draft, draft, visible)).not.toThrow();
    expect(stripHiddenSurveyCounts(draft)).toEqual(draft);
    expect(collectSegmentFilterSurveyIds("not a tree" as unknown as TBaseFilters)).toEqual([]);
  });
});

describe("collectAddedFilterSurveyIds (ENG-7539)", () => {
  test("names a survey put into an existing rule, or named by a new rule", () => {
    const stored = [interaction("f1", ["a"])];
    expect(collectAddedFilterSurveyIds([interaction("f1", ["a", "b"])], stored)).toEqual(["b"]);
    expect(collectAddedFilterSurveyIds([interaction("f1", ["a"]), interaction("f2", ["a"])], stored)).toEqual(
      ["a"]
    );
  });

  test("a filter id that isn't unique in both trees is a new rule, all of whose surveys are added", () => {
    const stored = [interaction("f1", ["restricted"])];
    // Reusing the stored rule's id for a copy of it.
    expect(
      collectAddedFilterSurveyIds(
        [interaction("f1", ["restricted"]), interaction("f1", ["restricted"])],
        stored
      )
    ).toEqual(["restricted"]);
    // A stored tree that already holds the id twice vouches for neither.
    const storedTwice = [interaction("f1", ["restricted"]), interaction("f1", ["other"])];
    expect(collectAddedFilterSurveyIds([interaction("f1", ["restricted"])], storedTwice)).toEqual([
      "restricted",
    ]);
  });

  test("an edited rule keeps its surveys", () => {
    const stored = [interaction("f1", ["a"])];
    expect(collectAddedFilterSurveyIds([interaction("f1", ["a"], { operator: "haveSeen" })], stored)).toEqual(
      []
    );
  });

  // CodeRabbit 4928619101: no Restricted id lies dormant in a rule scoped to any survey.
  test("a rule scoped to any survey stores its ids as added, and switching one to specific names them anew", () => {
    expect(collectAddedFilterSurveyIds([interaction("f2", ["b"], { scope: "any" })], [])).toEqual(["b"]);
    const dormant = [interaction("f1", ["b"], { scope: "any" })];
    expect(collectAddedFilterSurveyIds([interaction("f1", ["b"])], dormant)).toEqual(["b"]);
    // Sent back unchanged, a stored dormant id adds nothing.
    expect(collectAddedFilterSurveyIds(dormant, dormant)).toEqual([]);
  });
});
