import {
  ANSWER_KINDS,
  TENANT_FILTER,
  cubeConfig,
  securityContext,
} from "./__mocks__/cube-query-rewrite-fixtures";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const require = createRequire(import.meta.url);
const cubeSchemaPath = require.resolve("../../../../../../../docker/cube/schema/FeedbackRecords.js");

const { queryRewrite } = cubeConfig;

describe("cube embedded-data members", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const specsFor = (edKeys: unknown) =>
    cubeConfig.getEmbeddedDimensionSpecs({ securityContext: { ...securityContext, edKeys } });

  test("compiles no member for a dataset without keys", () => {
    expect(specsFor(undefined)).toEqual([]);
    expect(specsFor([])).toEqual([]);
    expect(specsFor("plan")).toEqual([]);
  });

  test("names each key ed_<slug>_<hash>, keeping keys that slug alike apart", () => {
    const names = specsFor(["plan", "Plan", "plan ", "área manager", "Area-Manager"]).map((spec) => [
      spec.key,
      spec.name,
    ]);

    expect(names).toEqual([
      ["Area-Manager", expect.stringMatching(/^ed_area_manager_[0-9a-f]{8}$/)],
      ["Plan", expect.stringMatching(/^ed_plan_[0-9a-f]{8}$/)],
      ["plan", "ed_plan_64879f7d"],
      ["plan ", expect.stringMatching(/^ed_plan_[0-9a-f]{8}$/)],
      ["área manager", expect.stringMatching(/^ed_area_manager_[0-9a-f]{8}$/)],
    ]);
    expect(new Set(names.map(([, name]) => name)).size).toBe(5);
  });

  test("names a key with no ASCII letters or digits by its hash alone", () => {
    const [spec] = specsFor(["区域 🎉"]);
    expect(spec.name).toMatch(/^ed_[0-9a-f]{8}$/);
    expect(spec.equalsName).toBe(spec.name.replace(/^ed_/, "edc_"));
    expect(spec.normalizedName).toBe(spec.name.replace(/^ed_/, "edv_"));
  });

  test("drops blank keys, keys over 128 characters, non-strings and duplicates, and caps at 110", () => {
    expect(
      specsFor(["", "   ", "x".repeat(129), 7, null, "ok", "ok", "y".repeat(128)]).map((spec) => spec.key)
    ).toEqual(["ok", "y".repeat(128)]);

    const many = Array.from({ length: 150 }, (_, index) => `key_${String(index).padStart(3, "0")}`);
    const specs = specsFor(many);
    // The app's 100 top keys plus one bucket of 10 rarer keys; the first 110 the token lists win.
    expect(specs).toHaveLength(110);
    expect(specs.map((spec) => spec.key)).toEqual(many.slice(0, 110));
  });

  test("writes keys into SQL as escaped literals only", () => {
    const awkward = [
      "O'Brien's",
      "$1$",
      "a?b",
      "${CUBE}",
      "back\\slash",
      "区域",
      "🎉",
      "x'); DROP TABLE x; --",
    ];
    for (const key of awkward) {
      const literal = cubeConfig.toSafeSqlStringLiteral(key);
      expect(literal).toMatch(/^E'[A-Za-z0-9 _\\-]*'$/);
      expect(literal.slice(2, -1)).not.toMatch(/['$?{}]/);
    }
    expect(cubeConfig.toSafeSqlStringLiteral("O'Brien $1$")).toBe("E'O\\u0027Brien \\u00241\\u0024'");
    expect(cubeConfig.toSafeSqlStringLiteral("🎉")).toBe("E'\\U0001f389'");
    expect(specsFor(["$1$"])[0].valueSql).toBe("metadata->'embedded_data'->>E'\\u00241\\u0024'");
  });

  test("narrows equals filters with a containment predicate that also matches numbers and booleans", () => {
    const sql = cubeConfig.getEmbeddedContainmentSql("E'seats'", ["$0$", "$1$"]);

    expect(sql).toContain("metadata->'embedded_data' @> jsonb_build_object(E'seats', $0$::text)");
    expect(sql).toContain("($1$::text)::numeric");
    expect(sql).toContain("($1$::text)::boolean");
    expect(cubeConfig.getEmbeddedContainmentSql("E'seats'", [])).toBe("1 = 1");
  });

  test("compiles a numeric twin edn_<suffix> beside every key", () => {
    const [spec] = specsFor(["plan"]);
    expect(spec.numberName).toBe("edn_plan_64879f7d");
    expect(spec.numberName).toBe(spec.name.replace(/^ed_/, "edn_"));
  });

  test("reads a value as a number only when it is one, with no `?` for Cube to rewrite", () => {
    const sql = cubeConfig.toSafeNumericSql("t.v");
    expect(sql).toMatch(/^CASE WHEN t\.v ~ '(.+)' THEN \(t\.v\)::numeric END$/);
    expect(sql).not.toContain("?");
    // The pattern is a POSIX regex Postgres and JavaScript read alike for these characters.
    const pattern = new RegExp(/~ '(.+)' THEN/.exec(sql)?.[1] ?? "$^");
    for (const numeric of ["10", " 1.5 ", "-3e2", "+.5", "7.", "1E10", "0042"]) {
      expect(pattern.test(numeric)).toBe(true);
    }
    for (const text of ["n/a", "", " ", "1.2.3", "1e1000", "1e", "--1", "1,5", "Infinity", "NaN", "0x1F"]) {
      expect(pattern.test(text)).toBe(false);
    }
  });

  test("leaves a numeric twin's filters as written: it is no reserved member, and equals stays on it", () => {
    const filters = [
      { member: "FeedbackRecords.edn_plan_64879f7d", operator: "gt", values: ["10"] },
      { member: "FeedbackRecords.edn_plan_64879f7d", operator: "equals", values: ["12"] },
    ];
    const rewritten = queryRewrite({ measures: ["FeedbackRecords.count"], filters }, { securityContext });
    expect(rewritten.filters).toEqual([...filters, TENANT_FILTER]);
  });

  test("moves only equals on an embedded member onto its containment twin", () => {
    const rewritten = queryRewrite(
      {
        measures: ["FeedbackRecords.count"],
        dimensions: ["FeedbackRecords.ed_plan_64879f7d"],
        filters: [
          { member: "FeedbackRecords.ed_plan_64879f7d", operator: "equals", values: ["Pro"] },
          {
            or: [
              { member: "FeedbackRecords.ed_region_0a1b2c3d", operator: "notEquals", values: ["North"] },
              { member: "FeedbackRecords.ed_region_0a1b2c3d", operator: "equals", values: ["South"] },
            ],
          },
          { member: "FeedbackRecords.ed_plan_64879f7d", operator: "contains", values: ["Pr"] },
        ],
      },
      { securityContext }
    );

    expect(rewritten.dimensions).toEqual(["FeedbackRecords.ed_plan_64879f7d"]);
    expect(rewritten.filters).toEqual([
      // Exact-case: an embedded value is matched as collected, never lowercased.
      { member: "FeedbackRecords.edc_plan_64879f7d", operator: "equals", values: ["Pro"] },
      {
        or: [
          { member: "FeedbackRecords.ed_region_0a1b2c3d", operator: "notEquals", values: ["North"] },
          { member: "FeedbackRecords.edc_region_0a1b2c3d", operator: "equals", values: ["South"] },
        ],
      },
      { member: "FeedbackRecords.ed_plan_64879f7d", operator: "contains", values: ["Pr"] },
      TENANT_FILTER,
    ]);
  });

  test("moves equals onto the twin when a filter names its member as `dimension`", () => {
    const rewritten = queryRewrite(
      {
        measures: ["FeedbackRecords.count"],
        filters: [
          { dimension: "FeedbackRecords.ed_plan_64879f7d", operator: "equals", values: ["Pro"] },
          {
            or: [{ dimension: "FeedbackRecords.ed_plan_64879f7d", operator: "notEquals", values: ["Free"] }],
          },
        ],
      },
      { securityContext }
    );

    expect(rewritten.filters).toEqual([
      { dimension: "FeedbackRecords.edc_plan_64879f7d", operator: "equals", values: ["Pro"] },
      { or: [{ dimension: "FeedbackRecords.ed_plan_64879f7d", operator: "notEquals", values: ["Free"] }] },
      TENANT_FILTER,
    ]);
  });

  test("compiles one model per dataset and key set, and shares the plain one", () => {
    const appId = (extra: Record<string, unknown>) =>
      cubeConfig.contextToAppId({ securityContext: { ...securityContext, ...extra } });

    expect(appId({})).toBe("FB_BASE");
    expect(appId({ edKeys: ["", "   "] })).toBe("FB_BASE");
    expect(cubeConfig.contextToAppId({})).toBe("FB_BASE");
    expect(appId({ edKeys: ["plan", "region"] })).toMatch(/^FB_ED_[0-9a-f]{32}$/);
    // Order does not matter, the key set does; and so does the dataset.
    expect(appId({ edKeys: ["region", "plan"] })).toBe(appId({ edKeys: ["plan", "region"] }));
    expect(appId({ edKeys: ["plan"] })).not.toBe(appId({ edKeys: ["plan", "region"] }));
    expect(appId({ edKeys: ["plan"], tenantId: "frd-2", feedbackDirectoryId: "frd-2" })).not.toBe(
      appId({ edKeys: ["plan"] })
    );
    // An answer-kind claim is per query and must not fork the model.
    expect(appId({ edKeys: ["plan"], answerKinds: ANSWER_KINDS })).toBe(appId({ edKeys: ["plan"] }));
  });

  test("bounds the compiled-model cache unless the operator set it", () => {
    // About 2-5 MB per compiled model (measured): 60 models stay within the chart's 1 GiB limit.
    expect(cubeConfig.compilerCacheSize).toBe(60);
    // The same 500 members per model the cache size implies, so neither limit undercuts the other.
    expect(cubeConfig.maxCompiledMembers).toBe(30_000);
    expect((cubeConfig.maxCompiledMembers ?? 0) / (cubeConfig.compilerCacheSize ?? 1)).toBe(500);
    // Cube validates its options strictly: the model's helpers must not be enumerable options.
    expect(Object.keys(cubeConfig).sort()).toEqual([
      "compilerCacheSize",
      "contextToAppId",
      "maxCompiledMembers",
      "queryRewrite",
    ]);
  });

  test("the schema joins exactly as many AnswerFilter aliases as the rewrite numbers", () => {
    const schemaSource = readFileSync(cubeSchemaPath, "utf8");
    const joined = [...schemaSource.matchAll(/^ {6}AnswerFilter(\d+): \{$/gm)].map(([, index]) =>
      Number(index)
    );

    expect(joined).toEqual(
      Array.from({ length: cubeConfig.ANSWER_FILTER_ALIAS_COUNT }, (_, index) => index + 1)
    );
  });
});

describe("cube queryRewrite: Dashboard Viewer access (ADR-0061)", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const rewrite = (viewerAccess: unknown) =>
    queryRewrite(
      { measures: ["FeedbackRecords.count"], filters: [] },
      { securityContext: { ...securityContext, viewerAccess } }
    ).filters as Record<string, unknown>[];

  test("appends an and group of case-insensitive equals filters, with every value trimmed", () => {
    const filters = rewrite({
      join: "all",
      conditions: [
        { member: "FeedbackRecords.metadataCountry", values: [" Germany ", "FRANCE"] },
        { member: "FeedbackRecords.sourceName", values: ["Web"] },
      ],
    });
    expect(filters[0]).toEqual({
      and: [
        {
          member: "FeedbackRecords.metadataCountryNormalized",
          operator: "equals",
          values: ["germany", "france"],
        },
        { member: "FeedbackRecords.sourceNameNormalized", operator: "equals", values: ["web"] },
      ],
    });
    expect(filters[1]).toMatchObject({ member: "FeedbackRecords.tenantId", values: ["frd-1"] });
  });

  test("an any join becomes an or group", () => {
    const filters = rewrite({
      join: "any",
      conditions: [
        { member: "FeedbackRecords.metadataCountry", values: ["DE"] },
        { member: "FeedbackRecords.language", values: ["de"] },
      ],
    });
    expect(Object.keys(filters[0])).toEqual(["or"]);
  });

  test("a condition without a value matches nothing", () => {
    const filters = rewrite({
      join: "any",
      conditions: [{ member: "FeedbackRecords.metadataCountry", values: ["  "] }],
    });
    expect(filters[0]).toEqual({
      or: [
        { member: "FeedbackRecords.tenantId", operator: "equals", values: ["__viewer_access_no_match__"] },
      ],
    });
  });

  test("an embedded-key condition matches on the key's normalized twin, ignoring case and spaces", () => {
    const filters = rewrite({
      join: "all",
      conditions: [{ member: "FeedbackRecords.ed_region_1a2b3c4d", values: [" Sweden ", "EU"] }],
    });
    // Not the equals twin: its exact containment prefilter would drop " sweden" or "SWEDEN" records.
    expect(filters[0]).toEqual({
      and: [{ member: "FeedbackRecords.edv_region_1a2b3c4d", operator: "equals", values: ["sweden", "eu"] }],
    });
  });

  test("leaves a caller's embedded equals filter exact, beside a normalized viewer condition", () => {
    const filters = queryRewrite(
      {
        measures: ["FeedbackRecords.count"],
        filters: [{ member: "FeedbackRecords.ed_region_1a2b3c4d", operator: "equals", values: ["EU"] }],
      },
      {
        securityContext: {
          ...securityContext,
          viewerAccess: {
            join: "all",
            conditions: [{ member: "FeedbackRecords.ed_region_1a2b3c4d", values: ["eu"] }],
          },
        },
      }
    ).filters as Record<string, unknown>[];
    expect(filters.slice(0, 2)).toEqual([
      { member: "FeedbackRecords.edc_region_1a2b3c4d", operator: "equals", values: ["EU"] },
      { and: [{ member: "FeedbackRecords.edv_region_1a2b3c4d", operator: "equals", values: ["eu"] }] },
    ]);
  });

  test("refuses a claim outside its bounds or naming another member", () => {
    const tooMany = Array.from({ length: 11 }, () => ({
      member: "FeedbackRecords.language",
      values: ["de"],
    }));
    for (const claim of [
      { join: "some", conditions: [{ member: "FeedbackRecords.language", values: ["de"] }] },
      { join: "all", conditions: [] },
      { join: "all", conditions: tooMany },
      { join: "all", conditions: [{ member: "FeedbackRecords.valueText", values: ["x"] }] },
      { join: "all", conditions: [{ member: "FeedbackRecords.language", values: Array(51).fill("de") }] },
      { join: "all", conditions: [{ member: "FeedbackRecords.language", values: ["x".repeat(256)] }] },
    ]) {
      expect(() => rewrite(claim)).toThrow("invalid viewerAccess claim");
    }
  });

  test("passes the claim to the subqueries of a Response table, which its filter group does not reach", () => {
    const key = "Region";
    const [spec] = cubeConfig.getEmbeddedDimensionSpecs({
      securityContext: { ...securityContext, edKeys: [key] },
    });
    const viewerAccess = {
      join: "any",
      conditions: [
        { member: "FeedbackRecords.metadataCountry", values: [" Germany ", " "] },
        { member: "FeedbackRecords.language", values: [] },
        { member: `FeedbackRecords.${spec.name}`, values: ["North"] },
      ],
    };
    const sortedBy = (measure: string, segments?: string[]) =>
      (
        queryRewrite(
          { measures: [measure], filters: [], ...(segments ? { segments } : {}) },
          { securityContext: { ...securityContext, edKeys: [key], viewerAccess } }
        ).filters as { member?: string; values?: string[] }[]
      ).find(({ member }) => member === "FeedbackRecords.sortAccess");

    expect(sortedBy("FeedbackRecords.sortCollectedAt")).toBeUndefined();
    for (const filter of [
      sortedBy("FeedbackRecords.sortAnswerRising"),
      sortedBy("FeedbackRecords.sortAnswerFalling"),
      sortedBy("FeedbackRecords.sortCollectedAt", ["FeedbackRecords.tableAnswered"]),
      sortedBy("FeedbackRecords.uniqueResponses", ["FeedbackRecords.tableAnswered"]),
    ]) {
      expect(filter).toMatchObject({ operator: "notEquals" });
      expect(JSON.parse(filter?.values?.[0] ?? "null")).toEqual({
        join: "any",
        conditions: [
          { place: "metadata", name: "country", values: ["germany"] },
          { place: "column", name: "language", values: [] },
          { place: "embedded", name: "Region", values: ["north"] },
        ],
      });
    }
  });

  test("refuses a caller's own access for that subquery", () => {
    expect(() =>
      queryRewrite(
        {
          measures: ["FeedbackRecords.count"],
          filters: [{ member: "FeedbackRecords.sortAccess", operator: "notEquals", values: ["{}"] }],
        },
        { securityContext }
      )
    ).toThrow("reserved member");
  });

  test("no claim leaves the query as before", () => {
    const filters = rewrite(undefined);
    expect(filters).toHaveLength(1);
  });
});
