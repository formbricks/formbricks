import { asRead } from "./__mocks__/utils-fixtures";
import { describe, expect, test } from "vitest";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getReservedFilterEntries } from "./utils";
import { RESERVED_FILTER_LOCATORS, buildWhereClause } from "./where-clause";

describe("Response Utils", () => {
  describe("buildWhereClause – reserved + variables filters (ENG-1848)", () => {
    const reservedSurvey = asRead({
      id: "s3",
      name: "ReservedSurvey",
      blocks: [],
      questions: [],
      type: "link",
      hiddenFields: { enabled: true, fieldIds: [] },
      variables: [{ id: "var_score", name: "score", type: "number" as const, value: 0 }],
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "e3",
      createdBy: "u3",
      status: "inProgress",
    });

    test("reserved string field filters its meta path with the catalog name", () => {
      const result = buildWhereClause(reservedSurvey, {
        reserved: { utmSource: { op: "equals", value: "newsletter" } },
      });
      expect(result.AND).toContainEqual({
        AND: [{ meta: { path: ["utmSource"], equals: "newsletter" } }],
      });
    });

    test("deviceType remaps to the stored userAgent.device path", () => {
      const result = buildWhereClause(reservedSurvey, {
        reserved: { deviceType: { op: "equals", value: "desktop" } },
      });
      expect(result.AND).toContainEqual({
        AND: [{ meta: { path: ["userAgent", "device"], equals: "desktop" } }],
      });
    });

    // ADR 0079: the invite's ID is a column of its own, not a `meta` path.
    test.each([
      [{ op: "isSet" } as const, { inviteId: { not: null } }],
      [{ op: "isNotSet" } as const, { inviteId: null }],
      [{ op: "equals", value: "clin1" } as const, { inviteId: "clin1" }],
      [
        { op: "notEquals", value: "clin1" } as const,
        { OR: [{ inviteId: { not: "clin1" } }, { inviteId: null }] },
      ],
      [{ op: "startsWith", value: "clin" } as const, { inviteId: { startsWith: "clin" } }],
      [{ op: "doesNotContain", value: "x" } as const, { NOT: { inviteId: { contains: "x" } } }],
    ])("inviteId filters its own column: %o", (condition, expected) => {
      const result = buildWhereClause(reservedSurvey, { reserved: { inviteId: condition } });
      expect(result.AND).toContainEqual({ AND: [expected] });
    });

    test("inviteId takes no comparison, which a string can't have", () => {
      const result = buildWhereClause(reservedSurvey, {
        reserved: { inviteId: { op: "greaterThan", value: 3 } },
      });
      expect(JSON.stringify(result)).not.toContain("inviteId");
    });

    test("number-typed reserved field compares numerically", () => {
      const result = buildWhereClause(reservedSurvey, {
        reserved: { screenWidth: { op: "greaterThan", value: 1000 } },
      });
      expect(result.AND).toContainEqual({
        AND: [{ meta: { path: ["screenWidth"], gt: 1000 } }],
      });
    });

    test("latitude and longitude filter numerically on their own meta keys (ENG-7817)", () => {
      const result = buildWhereClause(reservedSurvey, {
        reserved: {
          latitude: { op: "greaterThan", value: 38 },
          longitude: { op: "lessThan", value: -77 },
        },
      });
      expect(result.AND).toContainEqual({
        AND: [{ meta: { path: ["latitude"], gt: 38 } }, { meta: { path: ["longitude"], lt: -77 } }],
      });
    });

    test("negated text ops wrap in NOT, and notEquals also matches absent values", () => {
      const contains = buildWhereClause(reservedSurvey, {
        reserved: { pagePath: { op: "doesNotContain", value: "/checkout" } },
      });
      expect(contains.AND).toContainEqual({
        AND: [{ NOT: { meta: { path: ["pagePath"], string_contains: "/checkout" } } }],
      });

      const notEquals = buildWhereClause(reservedSurvey, {
        reserved: { country: { op: "notEquals", value: "DE" } },
      });
      // Prisma.DbNull stringifies to {}, hence the regex assertion (same trick as notUploaded in utils.test.ts).
      expect(JSON.stringify(notEquals.AND)).toMatch(
        /"OR":\[\{"meta":\{"path":\["country"\],"not":"DE"\}\},\{"meta":\{"path":\["country"\],"equals":\{\}\}\}\]/
      );
    });

    test("isSet / isNotSet match presence via DbNull", () => {
      const isSet = buildWhereClause(reservedSurvey, { reserved: { utmSource: { op: "isSet" } } });
      expect(JSON.stringify(isSet.AND)).toMatch(/"meta":\{"path":\["utmSource"\],"not":\{\}\}/);

      const isNotSet = buildWhereClause(reservedSurvey, { reserved: { utmSource: { op: "isNotSet" } } });
      expect(JSON.stringify(isNotSet.AND)).toMatch(/"meta":\{"path":\["utmSource"\],"equals":\{\}\}/);
    });

    test("durationSeconds filters ttc._total milliseconds through Math.round windows", () => {
      const equals = buildWhereClause(reservedSurvey, {
        reserved: { durationSeconds: { op: "equals", value: 13 } },
      });
      expect(equals.AND).toContainEqual({
        AND: [
          {
            AND: [{ ttc: { path: ["_total"], gte: 12500 } }, { ttc: { path: ["_total"], lt: 13500 } }],
          },
        ],
      });

      // rounded > 60 starts at 60500ms (60499 rounds DOWN to 60), rounded < 60 ends below 59500.
      const greaterThan = buildWhereClause(reservedSurvey, {
        reserved: { durationSeconds: { op: "greaterThan", value: 60 } },
      });
      expect(greaterThan.AND).toContainEqual({ AND: [{ ttc: { path: ["_total"], gte: 60500 } }] });

      const lessThan = buildWhereClause(reservedSurvey, {
        reserved: { durationSeconds: { op: "lessThan", value: 60 } },
      });
      expect(lessThan.AND).toContainEqual({ AND: [{ ttc: { path: ["_total"], lt: 59500 } }] });
    });

    test("fails closed: shadowed, unknown, and type-mismatched conditions emit nothing", () => {
      // `url` is declared as an ingested field here, so the reserved read must never be queried.
      const shadowingSurvey = asRead({
        ...reservedSurvey,
        hiddenFields: { enabled: true, fieldIds: ["url"] },
      });
      const shadowed = buildWhereClause(shadowingSurvey, {
        reserved: { url: { op: "equals", value: "https://x.test" } },
      });
      expect(shadowed.AND).toContainEqual({ AND: [] });

      const unknown = buildWhereClause(reservedSurvey, {
        reserved: { notInCatalog: { op: "equals", value: "x" } },
      });
      expect(unknown.AND).toContainEqual({ AND: [] });

      // A text op on the number-typed duration entry has no meaningful translation.
      const mismatched = buildWhereClause(reservedSurvey, {
        reserved: { durationSeconds: { op: "contains", value: "6" } },
      });
      expect(mismatched.AND).toContainEqual({ AND: [] });

      // Same for a text op on a number-typed meta entry: no filter that its value can never match.
      const textOnNumber = buildWhereClause(reservedSurvey, {
        reserved: { screenWidth: { op: "contains", value: "1" } },
      });
      expect(textOnNumber.AND).toContainEqual({ AND: [] });
    });

    test("prototype-chain keys never resolve a locator", () => {
      // z.record keys are unrestricted, so a crafted criteria can carry these; a plain index lookup
      // would resolve them through Object.prototype and hand Prisma an undefined path.
      const crafted = JSON.parse(
        '{"__proto__":{"op":"equals","value":"x"},"constructor":{"op":"equals","value":"x"},"hasOwnProperty":{"op":"isSet"}}'
      );
      const result = buildWhereClause(reservedSurvey, { reserved: crafted });
      expect(result.AND).toContainEqual({ AND: [] });
    });

    test("every comparison and text-op arm translates one-to-one", () => {
      const cases: Array<[object, object]> = [
        [
          { screenWidth: { op: "lessThan" as const, value: 800 } },
          { meta: { path: ["screenWidth"], lt: 800 } },
        ],
        [
          { screenWidth: { op: "lessEqual" as const, value: 800 } },
          { meta: { path: ["screenWidth"], lte: 800 } },
        ],
        [
          { screenWidth: { op: "greaterEqual" as const, value: 800 } },
          { meta: { path: ["screenWidth"], gte: 800 } },
        ],
        [
          { pagePath: { op: "contains" as const, value: "/checkout" } },
          { meta: { path: ["pagePath"], string_contains: "/checkout" } },
        ],
        [
          { pagePath: { op: "startsWith" as const, value: "/app" } },
          { meta: { path: ["pagePath"], string_starts_with: "/app" } },
        ],
        [
          { pagePath: { op: "doesNotStartWith" as const, value: "/app" } },
          { NOT: { meta: { path: ["pagePath"], string_starts_with: "/app" } } },
        ],
        [
          { pagePath: { op: "endsWith" as const, value: "/done" } },
          { meta: { path: ["pagePath"], string_ends_with: "/done" } },
        ],
        [
          { pagePath: { op: "doesNotEndWith" as const, value: "/done" } },
          { NOT: { meta: { path: ["pagePath"], string_ends_with: "/done" } } },
        ],
      ];
      for (const [reserved, expected] of cases) {
        const result = buildWhereClause(reservedSurvey, { reserved } as never);
        expect(result.AND).toContainEqual({ AND: [expected] });
      }
    });

    test("duration bounds stay consistent with the projection at every boundary", () => {
      const lessEqual = buildWhereClause(reservedSurvey, {
        reserved: { durationSeconds: { op: "lessEqual", value: 60 } },
      });
      expect(lessEqual.AND).toContainEqual({ AND: [{ ttc: { path: ["_total"], lt: 60500 } }] });

      const greaterEqual = buildWhereClause(reservedSurvey, {
        reserved: { durationSeconds: { op: "greaterEqual", value: 60 } },
      });
      expect(greaterEqual.AND).toContainEqual({ AND: [{ ttc: { path: ["_total"], gte: 59500 } }] });

      const notEquals = buildWhereClause(reservedSurvey, {
        reserved: { durationSeconds: { op: "notEquals", value: 13 } },
      });
      expect(JSON.stringify(notEquals.AND)).toMatch(
        /"OR":\[\{"ttc":\{"path":\["_total"\],"lt":12500\}\},\{"ttc":\{"path":\["_total"\],"gte":13500\}\},\{"ttc":\{"path":\["_total"\],"equals":\{\}\}\}\]/
      );

      // A non-numeric value cannot form a window — nothing is emitted.
      const notANumber = buildWhereClause(reservedSurvey, {
        reserved: { durationSeconds: { op: "equals", value: "abc" } },
      });
      expect(notANumber.AND).toContainEqual({ AND: [] });
    });

    test("data text ops: remaining arms translate one-to-one", () => {
      const cases: Array<[object, object]> = [
        [
          { plan: { op: "doesNotContain" as const, value: "trial" } },
          { NOT: { data: { path: ["plan"], string_contains: "trial" } } },
        ],
        [
          { plan: { op: "startsWith" as const, value: "gold" } },
          { data: { path: ["plan"], string_starts_with: "gold" } },
        ],
        [
          { plan: { op: "doesNotStartWith" as const, value: "gold" } },
          { NOT: { data: { path: ["plan"], string_starts_with: "gold" } } },
        ],
        [
          { plan: { op: "endsWith" as const, value: "-v2" } },
          { data: { path: ["plan"], string_ends_with: "-v2" } },
        ],
      ];
      for (const [data, expected] of cases) {
        const result = buildWhereClause(reservedSurvey, { data } as never);
        expect(result.AND).toContainEqual({ AND: [expected] });
      }
    });

    test("variables filter by computed storageKey, unknown keys emit nothing", () => {
      const known = buildWhereClause(reservedSurvey, {
        variables: { var_score: { op: "greaterEqual", value: 5 } },
      });
      expect(known.AND).toContainEqual({
        AND: [{ variables: { path: ["var_score"], gte: 5 } }],
      });

      const unknown = buildWhereClause(reservedSurvey, {
        variables: { not_a_variable: { op: "equals", value: 5 } },
      });
      expect(unknown.AND).toContainEqual({ AND: [] });
    });

    test("ingested string fields get text ops through the data group", () => {
      const result = buildWhereClause(reservedSurvey, {
        data: { plan: { op: "contains", value: "gold" } },
      });
      expect(result.AND).toContainEqual({
        AND: [{ data: { path: ["plan"], string_contains: "gold" } }],
      });

      const negated = buildWhereClause(reservedSurvey, {
        data: { plan: { op: "doesNotEndWith", value: "-trial" } },
      });
      expect(negated.AND).toContainEqual({
        AND: [{ NOT: { data: { path: ["plan"], string_ends_with: "-trial" } } }],
      });
    });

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

  describe("getReservedFilterEntries (ENG-1848)", () => {
    const baseSurvey = asRead({
      id: "s4",
      name: "FilterEntriesSurvey",
      blocks: [],
      questions: [],
      type: "link",
      hiddenFields: { enabled: true, fieldIds: [] },
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "e4",
      createdBy: "u4",
      status: "inProgress",
      isAnonymizeResponsesEnabled: false,
      isCaptureIpEnabled: true,
    });

    test("offers the table's display entries plus durationSeconds, never ids or startedAt", () => {
      const names = getReservedFilterEntries(baseSurvey).map((entry) => entry.name);
      expect(names).toContain("utmSource");
      expect(names).toContain("browser");
      expect(names).toContain("durationSeconds");
      for (const excluded of ["responseId", "surveyId", "finished", "startedAt", "finishedAt", "language"]) {
        expect(names).not.toContain(excluded);
      }
    });

    test("a declared field owns its name — the reserved entry is dropped", () => {
      const shadowingSurvey = asRead({
        ...baseSurvey,
        hiddenFields: { enabled: true, fieldIds: ["url"] },
      });
      const names = getReservedFilterEntries(shadowingSurvey).map((entry) => entry.name);
      expect(names).not.toContain("url");
      expect(names).toContain("pagePath");
    });

    test("anonymized surveys keep hiding never-captured fields from the picker; ipAddress follows its capture toggle", () => {
      // ENG-2892 lifted the anonymize gate from the export only: the picker is about what the survey
      // collects from now on, the reserved export columns about what its responses hold.
      const anonymized = getReservedFilterEntries({
        ...baseSurvey,
        isAnonymizeResponsesEnabled: true,
      }).map((entry) => entry.name);
      for (const dropped of ["country", "browser", "os", "deviceType", "ipAddress"]) {
        expect(anonymized).not.toContain(dropped);
      }
      expect(anonymized).toContain("utmSource");

      const ipOff = getReservedFilterEntries({
        ...baseSurvey,
        isCaptureIpEnabled: false,
      }).map((entry) => entry.name);
      expect(ipOff).not.toContain("ipAddress");
      expect(ipOff).toContain("country");
    });
  });
});
