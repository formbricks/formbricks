import { describe, expect, test } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { type TResponseFilterCriteria } from "@formbricks/types/responses";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { buildWhereClause } from "./where-clause";

/**
 * The range condition a date-only filter value produces (ENG-3232) → Prisma. The rest of
 * `buildWhereClause` is exercised through the service and the integration suites; what is pinned
 * here is the one translation whose shape carries the semantics: a half-open `[min, max)` window,
 * and a complement that an absent value falls into.
 */

const embeddedField = (storageKey: string, source: string, dataType: string) => ({
  field: { name: storageKey, source, dataType, defaultValue: null, locked: false },
  link: { storageKey },
});

const survey = {
  id: "survey1",
  blocks: [],
  embeddedFields: [
    // The two groups live in different columns: `processIngestedFilters` writes ingested storage
    // keys into `data`, `processVariableFilters` writes computed ones into `variables`.
    embeddedField("signup_date", "ingested", "date"),
    embeddedField("coupon", "ingested", "string"),
    embeddedField("renewal_date", "computed", "date"),
    embeddedField("plan", "computed", "string"),
    embeddedField("visits", "ingested", "number"),
    embeddedField("score", "computed", "number"),
    embeddedField("qualified", "computed", "boolean"),
  ],
} as unknown as TSurvey;

/** The `AND` clause `buildWhereClause` pushes for one criteria group, unwrapped. */
const clausesFor = (filterCriteria: TResponseFilterCriteria) =>
  buildWhereClause(survey, filterCriteria).AND.flatMap((clause) =>
    clause && typeof clause === "object" && "AND" in clause ? (clause.AND ?? []) : []
  );

describe("buildWhereClause: date windows", () => {
  const window = { min: "2026-09-01", max: "2026-09-02" } as const;

  test("an ingested field's window becomes gte/lt on the data column", () => {
    expect(clausesFor({ data: { signup_date: { op: "inRange", ...window } } })).toEqual([
      {
        AND: [
          { data: { path: ["signup_date"], gte: window.min } },
          { data: { path: ["signup_date"], lt: window.max } },
        ],
      },
    ]);
  });

  test("the complement matches either side of the window, and an absent value", () => {
    expect(clausesFor({ data: { signup_date: { op: "notInRange", ...window } } })).toEqual([
      {
        OR: [
          { data: { path: ["signup_date"], lt: window.min } },
          { data: { path: ["signup_date"], gte: window.max } },
          { data: { path: ["signup_date"], equals: Prisma.DbNull } },
        ],
      },
    ]);
  });

  test("a computed field's window filters the variables column the same way", () => {
    expect(clausesFor({ variables: { renewal_date: { op: "inRange", ...window } } })).toEqual([
      {
        AND: [
          { variables: { path: ["renewal_date"], gte: window.min } },
          { variables: { path: ["renewal_date"], lt: window.max } },
        ],
      },
    ]);
  });

  test("the complement on the variables column matches either side, and an absent value", () => {
    // The data column's complement is pinned above; this is the other translator, and it is a
    // separate code path rather than the same one parameterised — so an inverted bound or a dropped
    // absent-value arm here would not show up there.
    expect(clausesFor({ variables: { renewal_date: { op: "notInRange", ...window } } })).toEqual([
      {
        OR: [
          { variables: { path: ["renewal_date"], lt: window.min } },
          { variables: { path: ["renewal_date"], gte: window.max } },
          { variables: { path: ["renewal_date"], equals: Prisma.DbNull } },
        ],
      },
    ]);
  });

  test("fails closed: a window on a string-typed field emits nothing, in either column", () => {
    // Nothing offers a range for a string field, so one could only have been crafted — and `lt` on
    // a string column would silently answer with a lexicographic slice of it.
    expect(clausesFor({ variables: { plan: { op: "inRange", ...window } } })).toEqual([]);
    expect(clausesFor({ variables: { plan: { op: "notInRange", ...window } } })).toEqual([]);
    expect(clausesFor({ data: { coupon: { op: "inRange", ...window } } })).toEqual([]);
    expect(clausesFor({ data: { coupon: { op: "notInRange", ...window } } })).toEqual([]);
  });

  test("fails closed: a window on a number-typed field emits nothing, in either column", () => {
    // The bounds are strings, so `gte`/`lt` against a stored number would compare across JSON types
    // rather than by value — "10" sorts before "9". Numbers filter through the numeric comparison
    // operators instead, which is all `buildTypedFieldCondition` ever gives a `number` field.
    expect(clausesFor({ data: { visits: { op: "inRange", ...window } } })).toEqual([]);
    expect(clausesFor({ data: { visits: { op: "notInRange", ...window } } })).toEqual([]);
    expect(clausesFor({ variables: { score: { op: "inRange", ...window } } })).toEqual([]);
    expect(clausesFor({ variables: { score: { op: "notInRange", ...window } } })).toEqual([]);
  });

  test("fails closed: a window on a key no ingested field answers for emits nothing", () => {
    // `data` is shared with element ids, so it cannot drop unrecognised keys the way `variables`
    // does — but a range is still only ever produced for an ingested field.
    expect(clausesFor({ data: { q1: { op: "inRange", ...window } } })).toEqual([]);
    expect(clausesFor({ data: { renewal_date: { op: "inRange", ...window } } })).toEqual([]);
  });
});

describe("buildWhereClause: one form field", () => {
  const formSurvey = {
    ...survey,
    blocks: [{ id: "b1", elements: [{ id: "form", type: "formFields", fields: [{ id: "company" }] }] }],
  } as unknown as TSurvey;
  const dataClauses = (data: NonNullable<TResponseFilterCriteria["data"]>) =>
    JSON.stringify(buildWhereClause(formSurvey, { data }));

  test("filters on the value inside the form's answer", () => {
    const equals = dataClauses({ "form.company": { op: "equals", value: "Acme" } });
    expect(equals).toContain('"path":["form","company"]');
    expect(equals).toContain('"Acme"');
    expect(dataClauses({ "form.company": { op: "submitted" } })).toContain('"path":["form","company"]');
    expect(dataClauses({ "form.company": { op: "skipped" } })).toContain('"path":["form","company"]');
  });

  test.each([
    ["doesNotContain", "string_contains"],
    ["doesNotStartWith", "string_starts_with"],
    ["doesNotEndWith", "string_ends_with"],
  ] as const)("%s keeps the people who left the field empty", (op, jsonKey) => {
    const path = ["form", "company"];
    expect(
      buildWhereClause(formSurvey, { data: { "form.company": { op, value: "Acme" } } }).AND
    ).toContainEqual({
      AND: [
        {
          OR: [{ NOT: { data: { path, [jsonKey]: "Acme" } } }, { data: { path, equals: Prisma.DbNull } }],
        },
      ],
    });
  });

  test("a key with a dot that names no form stays one key", () => {
    expect(dataClauses({ "utm.source": { op: "equals", value: "x" } })).toContain('"path":["utm.source"]');
  });
});

describe("buildWhereClause: outcome", () => {
  const conditions = (filter: TResponseFilterCriteria) =>
    buildWhereClause(survey, filter).AND.filter((clause) => "outcome" in clause);

  test("a filter that selects Low quality keeps only those", () => {
    expect(conditions({ outcome: "lowQuality" })).toEqual([{ outcome: "lowQuality" }]);
  });

  test("excludeLowQuality keeps only the responses without an outcome", () => {
    expect(conditions({ excludeLowQuality: true })).toEqual([{ outcome: null }]);
  });

  test("selecting Low quality wins over leaving them out, and no outcome filter adds no condition", () => {
    expect(conditions({ outcome: "lowQuality", excludeLowQuality: true })).toEqual([
      { outcome: "lowQuality" },
    ]);
    expect(conditions({})).toEqual([]);
  });
});

describe("buildWhereClause: statuses", () => {
  const clauses = (filter: TResponseFilterCriteria) => buildWhereClause(survey, filter).AND;

  test("several statuses match a response that is in any of them (ENG-7078)", () => {
    expect(clauses({ statuses: ["complete", "lowQuality"] })).toEqual([
      { OR: [{ finished: true }, { outcome: "lowQuality" }] },
    ]);
    expect(clauses({ statuses: ["partial", "lowQuality"] })).toEqual([
      { OR: [{ finished: false }, { outcome: "lowQuality" }] },
    ]);
  });

  test("no statuses add no condition", () => {
    expect(clauses({ statuses: [] })).toEqual([]);
  });

  test("leaving Low quality out yields to statuses that tick it, and applies when they do not", () => {
    expect(clauses({ statuses: ["complete", "lowQuality"], excludeLowQuality: true })).toEqual([
      { OR: [{ finished: true }, { outcome: "lowQuality" }] },
    ]);
    expect(clauses({ statuses: ["complete"], excludeLowQuality: true })).toContainEqual({ outcome: null });
  });
});

describe("buildWhereClause: a computed true/false field (ENG-6973)", () => {
  test("is True matches the stored boolean, and the string an API caller may have written", () => {
    expect(clausesFor({ variables: { qualified: { op: "equals", value: "true" } } })).toEqual([
      {
        OR: [
          { variables: { path: ["qualified"], equals: true } },
          { variables: { path: ["qualified"], equals: "true" } },
        ],
      },
    ]);
  });

  test("is not False matches any other value, and an unset field", () => {
    expect(clausesFor({ variables: { qualified: { op: "notEquals", value: "false" } } })).toEqual([
      {
        OR: [
          {
            AND: [
              { variables: { path: ["qualified"], not: false } },
              { variables: { path: ["qualified"], not: "false" } },
            ],
          },
          { variables: { path: ["qualified"], equals: Prisma.DbNull } },
        ],
      },
    ]);
  });

  test("is set stays a presence check", () => {
    expect(clausesFor({ variables: { qualified: { op: "isSet" } } })).toEqual([
      { variables: { path: ["qualified"], not: Prisma.DbNull } },
    ]);
  });
});
