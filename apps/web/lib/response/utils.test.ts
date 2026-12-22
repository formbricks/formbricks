import { asRead, reservedSurvey, textSurvey } from "./__mocks__/utils-fixtures";
import { describe, expect, test } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { MAX_RESPONSE_TTC, TResponseFilterCriteria } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { calculateTtcTotal, clampTtcBuckets, getChoiceIdByValue, getReservedFilterEntries } from "./utils";
import { RESERVED_FILTER_LOCATORS, buildWhereClause } from "./where-clause";

describe("Response Utils", () => {
  describe("calculateTtcTotal", () => {
    test("should calculate total time correctly", () => {
      const ttc = {
        question1: 10,
        question2: 20,
        question3: 30,
      };
      const result = calculateTtcTotal(ttc);
      expect(result._total).toBe(60);
    });

    test("should handle empty ttc object", () => {
      const ttc = {};
      const result = calculateTtcTotal(ttc);
      expect(result._total).toBe(0);
    });
  });

  describe("clampTtcBuckets", () => {
    test("clamps each element into [0, MAX_RESPONSE_TTC]", () => {
      expect({ ...clampTtcBuckets({ q1: -5, q2: 10 ** 12, q3: 1500 }) }).toEqual({
        q1: 0,
        q2: MAX_RESPONSE_TTC,
        q3: 1500,
      });
    });

    test("drops a caller-supplied _total, which is derived", () => {
      expect({ ...clampTtcBuckets({ q1: 10, _total: 99 }) }).toEqual({ q1: 10 });
    });

    // Element ids are chosen by survey authors, so `__proto__` is a legal key and must survive.
    test("keeps a __proto__ element instead of losing it to the prototype setter", () => {
      const ttc = JSON.parse('{"__proto__": 10}') as Record<string, number>;
      expect(Object.keys(clampTtcBuckets(ttc))).toEqual(["__proto__"]);
    });
  });

  describe("getChoiceIdByValue", () => {
    const element = {
      id: "q1",
      type: "multipleChoiceSingle",
      choices: [
        { id: "alpha", label: { default: "Alpha", de: "Alpha-DE" } },
        { id: "no", label: { default: "No", de: "Nein" } },
        { id: "other", label: { default: "Other", de: "Andere" } },
      ],
    } as unknown as Parameters<typeof getChoiceIdByValue>[1];

    test("matches the default label", () => {
      expect(getChoiceIdByValue("No", element)).toBe("no");
    });

    test("matches a translated label for the response language", () => {
      expect(getChoiceIdByValue("Alpha-DE", element, "de")).toBe("alpha");
    });

    test("prefers the response-language label over an earlier choice's default label", () => {
      const clash = {
        ...element,
        choices: [
          { id: "first", label: { default: "Nein", de: "Erste" } },
          { id: "second", label: { default: "Second", de: "Nein" } },
        ],
      } as Parameters<typeof getChoiceIdByValue>[1];
      expect(getChoiceIdByValue("Nein", clash, "de")).toBe("second");
    });

    test("prefers a translation over another choice's default label standing in for a blank one", () => {
      const blank = {
        ...element,
        choices: [
          { id: "a", label: { default: "Old", de: "" } },
          { id: "b", label: { default: "B", de: "Old" } },
        ],
      } as Parameters<typeof getChoiceIdByValue>[1];
      expect(getChoiceIdByValue("Old", blank, "de")).toBe("b");
    });

    test("falls back to the default label when the choice has no translation", () => {
      const untranslated = {
        ...element,
        choices: [{ id: "c", label: { default: "Maybe" } }],
      } as Parameters<typeof getChoiceIdByValue>[1];
      expect(getChoiceIdByValue("Maybe", untranslated, "de")).toBe("c");
    });

    test("an answer given with an earlier text keeps the option's id (ADR 0069)", () => {
      const renamed = {
        ...element,
        choices: [
          {
            id: "no",
            label: { default: "Nope", de: "Nö" },
            earlierLabels: { de: ["Nein"], default: ["No"] },
          },
        ],
      } as Parameters<typeof getChoiceIdByValue>[1];
      expect(getChoiceIdByValue("Nein", renamed, "de")).toBe("no");
      expect(getChoiceIdByValue("No", renamed, "de")).toBe("no");
    });

    test("an earlier text in the response language beats another option's default text", () => {
      const renamed = {
        ...element,
        choices: [
          { id: "a", label: { default: "A", ar: "جديد" }, earlierLabels: { ar: ["Old"] } },
          { id: "b", label: { default: "Old", ar: "ب" } },
        ],
      } as Parameters<typeof getChoiceIdByValue>[1];
      expect(getChoiceIdByValue("Old", renamed, "ar")).toBe("a");
    });

    test("does not match other languages' labels as free text", () => {
      expect(getChoiceIdByValue("Nein", element)).toBe("other");
    });

    test("falls back to other for free text", () => {
      expect(getChoiceIdByValue("something else", element, "de")).toBe("other");
    });
  });

  describe("buildWhereClause", () => {
    const mockSurvey: Partial<TSurvey> = asRead({
      id: "survey1",
      name: "Test Survey",
      blocks: [],
      questions: [],
      type: "app",
      hiddenFields: { enabled: true, fieldIds: [] },
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "env1",
      createdBy: "user1",
      status: "draft",
    });

    test("should build where clause with finished filter", () => {
      const filterCriteria = { finished: true };
      const result = buildWhereClause(mockSurvey as TSurvey, filterCriteria);
      expect(result.AND).toContainEqual({ finished: true });
    });

    test("should build where clause with the Low quality outcome filter", () => {
      const result = buildWhereClause(mockSurvey as TSurvey, { outcome: "lowQuality" });
      expect(result.AND).toContainEqual({ outcome: "lowQuality" });
    });

    test("should not constrain the outcome unless asked to", () => {
      const result = buildWhereClause(mockSurvey as TSurvey, { finished: true });
      expect(result.AND).not.toContainEqual(expect.objectContaining({ outcome: expect.anything() }));
    });

    test("should build where clause with date range", () => {
      const filterCriteria = {
        createdAt: {
          min: new Date("2024-01-01"),
          max: new Date("2024-12-31"),
        },
      };
      const result = buildWhereClause(mockSurvey as TSurvey, filterCriteria);
      expect(result.AND).toContainEqual({
        createdAt: {
          gte: new Date("2024-01-01"),
          lte: new Date("2024-12-31"),
        },
      });
    });

    test("should build where clause with tags", () => {
      const filterCriteria = {
        tags: {
          applied: ["tag1", "tag2"],
          notApplied: ["tag3"],
        },
      };
      const result = buildWhereClause(mockSurvey as TSurvey, filterCriteria);
      expect(result.AND).toHaveLength(1);
    });

    test("tagged with any of: one clause that matches either tag, beside the must-have ones", () => {
      const result = buildWhereClause(mockSurvey as TSurvey, {
        tags: { applied: ["beta"], appliedAny: ["vip", "churn risk"] },
      });
      expect(result.AND).toEqual([
        {
          AND: [
            { tags: { some: { tag: { name: "beta" } } } },
            { tags: { some: { tag: { name: { in: ["vip", "churn risk"] } } } } },
          ],
        },
      ]);
    });

    test("should build where clause with contact attributes", () => {
      const filterCriteria = {
        contactAttributes: {
          email: { op: "equals" as const, value: "test@example.com" },
        },
      };
      const result = buildWhereClause(mockSurvey as TSurvey, filterCriteria);
      expect(result.AND).toHaveLength(1);
    });

    test("should build where clause with contact attribute exclusions", () => {
      const filterCriteria = {
        contactAttributes: {
          email: { op: "notEquals" as const, value: "blocked@example.com" },
        },
      };
      const result = buildWhereClause(mockSurvey as TSurvey, filterCriteria);
      expect(result.AND).toEqual([
        {
          AND: [{ contactAttributes: { path: ["email"], not: "blocked@example.com" } }],
        },
      ]);
    });

    test("should build where clause with response IDs", () => {
      const result = buildWhereClause(mockSurvey as TSurvey, { responseIds: ["response1", "response2"] });
      expect(result.AND).toContainEqual({ id: { in: ["response1", "response2"] } });
    });

    test("should build where clause with quota filters", () => {
      const result = buildWhereClause(mockSurvey as TSurvey, {
        quotas: {
          quota1: { op: "screenedOutNotInQuota" },
          quota2: { op: "screenedIn" },
        },
      });

      expect(result.AND).toContainEqual({
        AND: [
          {
            NOT: {
              quotaLinks: {
                some: {
                  quotaId: "quota1",
                },
              },
            },
          },
          {
            quotaLinks: {
              some: {
                quotaId: "quota2",
                status: "screenedIn",
              },
            },
          },
        ],
      });
    });

    test("should omit empty quota filters", () => {
      const result = buildWhereClause(mockSurvey as TSurvey, { quotas: {} });
      expect(result.AND).toEqual([]);
    });
  });

  describe("buildWhereClause – others & meta filters", () => {
    const baseSurvey: Partial<TSurvey> = {
      id: "s1",
      name: "Survey",
      blocks: [],
      questions: [],
      type: "app",
      hiddenFields: { enabled: false, fieldIds: [] },
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "e1",
      createdBy: "u1",
      status: "inProgress",
    };

    test("others: equals & notEquals", () => {
      const criteria = {
        others: {
          Language: { op: "equals" as const, value: "en" },
          Region: { op: "notEquals" as const, value: "APAC" },
        },
      };
      const result = buildWhereClause(baseSurvey as TSurvey, criteria);
      expect(result.AND).toEqual([
        {
          AND: [{ language: "en" }, { region: { not: "APAC" } }],
        },
      ]);
    });

    test("meta: equals & notEquals map to userAgent paths", () => {
      const criteria = {
        meta: {
          browser: { op: "equals" as const, value: "Chrome" },
          os: { op: "notEquals" as const, value: "Windows" },
        },
      };
      const result = buildWhereClause(baseSurvey as TSurvey, criteria);
      expect(result.AND).toEqual([
        {
          AND: [
            { meta: { path: ["userAgent", "browser"], equals: "Chrome" } },
            { meta: { path: ["userAgent", "os"], not: "Windows" } },
          ],
        },
      ]);
    });

    test("meta: URL string comparison operations", () => {
      const testCases = [
        {
          name: "contains",
          criteria: { meta: { url: { op: "contains" as const, value: "example.com" } } },
          expected: { meta: { path: ["url"], string_contains: "example.com" } },
        },
        {
          name: "doesNotContain",
          criteria: { meta: { url: { op: "doesNotContain" as const, value: "test.com" } } },
          expected: { NOT: { meta: { path: ["url"], string_contains: "test.com" } } },
        },
        {
          name: "startsWith",
          criteria: { meta: { url: { op: "startsWith" as const, value: "https://" } } },
          expected: { meta: { path: ["url"], string_starts_with: "https://" } },
        },
        {
          name: "doesNotStartWith",
          criteria: { meta: { url: { op: "doesNotStartWith" as const, value: "http://" } } },
          expected: { NOT: { meta: { path: ["url"], string_starts_with: "http://" } } },
        },
        {
          name: "endsWith",
          criteria: { meta: { url: { op: "endsWith" as const, value: ".com" } } },
          expected: { meta: { path: ["url"], string_ends_with: ".com" } },
        },
        {
          name: "doesNotEndWith",
          criteria: { meta: { url: { op: "doesNotEndWith" as const, value: ".org" } } },
          expected: { NOT: { meta: { path: ["url"], string_ends_with: ".org" } } },
        },
      ];

      testCases.forEach(({ criteria, expected }) => {
        const result = buildWhereClause(baseSurvey as TSurvey, criteria);
        expect(result.AND).toEqual([{ AND: [expected] }]);
      });
    });
  });

  describe("buildWhereClause – data‐field filter operations", () => {
    const ops: Array<[string, NonNullable<TResponseFilterCriteria["data"]>[string], unknown]> = [
      ["submitted", { op: "submitted" }, { path: ["qText"], not: Prisma.DbNull }],
      ["filledOut", { op: "filledOut" }, { path: ["qText"], not: [] }],
      ["skipped", { op: "skipped" }, "OR"],
      ["equals", { op: "equals", value: "foo" }, { path: ["qText"], equals: "foo" }],
      ["notEquals", { op: "notEquals", value: "bar" }, "NOT"],
      ["lessThan", { op: "lessThan", value: 5 }, { path: ["qNum"], lt: 5 }],
      ["lessEqual", { op: "lessEqual", value: 10 }, { path: ["qNum"], lte: 10 }],
      ["greaterThan", { op: "greaterThan", value: 1 }, { path: ["qNum"], gt: 1 }],
      ["greaterEqual", { op: "greaterEqual", value: 2 }, { path: ["qNum"], gte: 2 }],
      [
        "includesAll",
        { op: "includesAll", value: ["a", "b"] },
        { path: ["qText"], array_contains: ["a", "b"] },
      ],
    ];

    const whereFor = (name: string, filter: (typeof ops)[number][1]) =>
      buildWhereClause(textSurvey as TSurvey, {
        data: {
          [["submitted", "filledOut", "equals", "includesAll"].includes(name) ? "qText" : "qNum"]: filter,
        },
      });
    const isOperatorCase = ([, , expected]: (typeof ops)[number]) => expected === "OR" || expected === "NOT";

    // for OR/NOT cases we just ensure the operator key exists
    ops.filter(isOperatorCase).forEach(([name, filter]) => {
      test(name, () => {
        expect(JSON.stringify(whereFor(name, filter))).toMatch(
          new RegExp(
            name === "skipped"
              ? `"OR":\\s*\\[`
              : `"not":"${"value" in filter && typeof filter.value === "string" ? filter.value : ""}"`
          )
        );
      });
    });

    ops
      .filter((op) => !isOperatorCase(op))
      .forEach(([name, filter, expected]) => {
        test(name, () => {
          expect(whereFor(name, filter).AND).toEqual([
            {
              AND: [{ data: expected }],
            },
          ]);
        });
      });

    test("uploaded & notUploaded", () => {
      const res1 = buildWhereClause(textSurvey as TSurvey, { data: { qText: { op: "uploaded" } } });
      expect(res1.AND).toContainEqual({
        AND: [{ data: { path: ["qText"], not: "skipped" } }],
      });

      const res2 = buildWhereClause(textSurvey as TSurvey, { data: { qText: { op: "notUploaded" } } });
      expect(JSON.stringify(res2)).toMatch(/"equals":"skipped"/);
      expect(JSON.stringify(res2)).toMatch(/"equals":{}/);
    });

    test("clicked, accepted & booked", () => {
      ["clicked", "accepted", "booked"].forEach((status) => {
        const key = status as "clicked" | "accepted" | "booked";
        const res = buildWhereClause(textSurvey as TSurvey, { data: { qText: { op: key } } });
        expect(res.AND).toEqual([{ AND: [{ data: { path: ["qText"], equals: status } }] }]);
      });
    });

    test("matrix", () => {
      const matrixSurvey: Partial<TSurvey> = {
        id: "s3",
        name: "MatrixSurvey",
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [
              {
                id: "qM",
                type: TSurveyElementTypeEnum.Matrix,
                headline: { default: "Matrix" },
                required: false,
                rows: [{ id: "r1", label: { default: "R1" } }],
                columns: [{ id: "c1", label: { default: "C1" } }],
                shuffleOption: "none",
                isDraft: false,
              },
            ],
          },
        ],
        questions: [],
        type: "app",
        hiddenFields: { enabled: false, fieldIds: [] },
        createdAt: new Date(),
        updatedAt: new Date(),
        workspaceId: "e3",
        createdBy: "u3",
        status: "inProgress",
      };
      const res = buildWhereClause(matrixSurvey as TSurvey, {
        data: { qM: { op: "matrix", value: { R1: "foo" } } },
      });
      expect(res.AND).toEqual([
        {
          AND: [
            {
              data: { path: ["qM", "R1"], equals: "foo" },
            },
          ],
        },
      ]);
    });

    test("matrix rules on several rows all apply", () => {
      const res = buildWhereClause(
        {
          id: "s4",
          blocks: [],
          questions: [],
          hiddenFields: { enabled: false, fieldIds: [] },
        } as unknown as TSurvey,
        {
          data: { qM: { op: "matrix", value: { R1: "foo", R2: "bar" } } },
        }
      );
      expect(res.AND).toEqual([
        {
          AND: [
            { data: { path: ["qM", "R1"], equals: "foo" } },
            { data: { path: ["qM", "R2"], equals: "bar" } },
          ],
        },
      ]);
    });
  });

  describe("buildWhereClause – reserved + variables filters (ENG-1848)", () => {
    test("anti-drift: every filterable catalog entry has a storage locator", () => {
      // The most permissive survey (nothing shadowed, nothing anonymized, IP captured) offers the
      // full filterable set — derived from the real function, so the rule lives in one place.
      const permissiveSurvey = {
        ...reservedSurvey,
        hiddenFields: { enabled: true, fieldIds: [] },
        variables: [],
        embeddedFields: [],
        isAnonymizeResponsesEnabled: false,
        isCaptureIpEnabled: true,
      } as TSurvey;
      const filterableNames = getReservedFilterEntries(permissiveSurvey).map((entry) => entry.name);
      expect(filterableNames.length).toBeGreaterThan(20);
      for (const name of filterableNames) {
        expect(RESERVED_FILTER_LOCATORS[name], `catalog entry "${name}" has no filter locator`).toBeDefined();
      }
    });
  });
});
