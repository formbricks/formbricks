import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test } from "vitest";
import { FEEDBACK_FIELDS } from "./schema-definition";

const chartCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../charts/formbricks/cube/schema/FeedbackRecords.js", import.meta.url)
);
const dockerCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../docker/cube/schema/FeedbackRecords.js", import.meta.url)
);

interface CubeMember {
  sql?: string;
  description?: string;
  filters?: { sql: string }[];
  public?: boolean;
}
interface CubeDefinition {
  dimensions: Record<string, CubeMember>;
  measures: Record<string, CubeMember>;
}

/**
 * Runs a deployed Cube schema file for real and hands back the model it defines, with `${CUBE}`
 * resolved to the table alias `TBL`. Reading the evaluated model rather than the file text is what
 * keeps these assertions honest: a member added or renamed later cannot sidestep them.
 */
const evaluateCubeSchema = (path: string): CubeDefinition => {
  let captured: CubeDefinition | undefined;
  // The model is compiled per dataset inside `asyncModule` (ENG-6893) and joins the AnswerFilterN
  // aliases (ENG-6894) and the taxonomy topic cubes (ENG-6989); it is evaluated here for a dataset
  // without embedded-data keys.
  process.env.CUBEJS_API_SECRET = process.env.CUBEJS_API_SECRET || "cube-secret";
  const cubeConfig = createRequire(import.meta.url)(
    path.replace(/schema\/FeedbackRecords\.js$/, "cube.js")
  ) as { ANSWER_FILTER_ALIAS_COUNT: number };
  const sandbox: Record<string, unknown> = {
    CUBE: "TBL",
    COMPILE_CONTEXT: { securityContext: {} },
    require: () => cubeConfig,
    asyncModule: (define: () => unknown) => {
      void define();
    },
    cube: (name: string, definition: CubeDefinition) => {
      if (name === "FeedbackRecords") captured = definition;
    },
  };
  for (let index = 1; index <= cubeConfig.ANSWER_FILTER_ALIAS_COUNT; index += 1) {
    sandbox[`AnswerFilter${index}`] = `AF${index}`;
  }
  // `${RecordTopic}` in a join names the alias; `${RecordTopic.topic}` in a dimension names its member.
  for (const [name, alias] of [
    ["RecordTopic", "RT"],
    ["ResponseTopic", "RST"],
  ]) {
    sandbox[name] = { toString: () => alias, topic: `${alias}.topic`, subtopic: `${alias}.subtopic` };
  }
  createContext(sandbox);
  runInContext(readFileSync(path, "utf8"), sandbox);
  if (!captured) throw new Error(`No cube() definition found in ${path}`);
  return captured;
};

interface CubeRecord {
  fieldType: string;
  value: number | null;
}

const SQL_NUMBER = String.raw`-?\d+(?:\.\d+)?`;

/**
 * The small SQL dialect the bucket filters are written in: comparisons on `field_type` and
 * `value_number` joined by AND. `BETWEEN` is supported because the pre-fix predicates used it —
 * dropping it would make this pass against the very code it has to fail on.
 *
 * Ordering here is IEEE-754, not Postgres: `NaN >= 9` is false in JS but true in Postgres, which
 * sorts NaN above every other `numeric` / `double precision` value. So NaN buckets as a promoter
 * on the real database and as nothing here — the partition still holds on both sides, just in
 * different buckets. NaN is unreachable anyway (Zod's `z.number()` rejects NaN and ±Infinity, and
 * both ingest paths drop it), so do not "fix" this by adding NaN to the value lists: it would
 * report a gap that the database does not have.
 */
const SQL_CLAUSES: { pattern: RegExp; holds: (match: RegExpExecArray, record: CubeRecord) => boolean }[] = [
  {
    pattern: /^TBL\.field_type = '([a-z_]+)'/,
    holds: (match, record) => record.fieldType === match[1],
  },
  {
    pattern: /^TBL\.value_number IS NOT NULL/,
    holds: (_match, record) => record.value !== null,
  },
  {
    pattern: new RegExp(String.raw`^TBL\.value_number BETWEEN (${SQL_NUMBER}) AND (${SQL_NUMBER})`),
    holds: (match, record) =>
      record.value !== null && record.value >= Number(match[1]) && record.value <= Number(match[2]),
  },
  {
    pattern: new RegExp(String.raw`^TBL\.value_number (>=|<=|<>|>|<|=) (${SQL_NUMBER})`),
    holds: (match, record) => {
      // SQL three-valued logic: every comparison against NULL is UNKNOWN, never true.
      if (record.value === null) return false;
      const operand = Number(match[2]);
      switch (match[1]) {
        case ">=":
          return record.value >= operand;
        case "<=":
          return record.value <= operand;
        case ">":
          return record.value > operand;
        case "<":
          return record.value < operand;
        case "=":
          return record.value === operand;
        default:
          return record.value !== operand;
      }
    },
  },
];

/**
 * Evaluates one of those predicates against a single record. A clause it cannot read throws rather
 * than evaluating to false, so a predicate rewritten into an unsupported form fails the suite
 * loudly instead of quietly reporting an empty bucket.
 */
const evaluateSqlPredicate = (sql: string, record: CubeRecord): boolean => {
  let rest = sql.replace(/\s+/g, " ").trim();
  let result = true;

  while (rest.length > 0) {
    const clause = SQL_CLAUSES.map((candidate) => ({
      candidate,
      match: candidate.pattern.exec(rest),
    })).find((entry): entry is { candidate: (typeof SQL_CLAUSES)[number]; match: RegExpExecArray } =>
      Boolean(entry.match)
    );
    if (!clause) throw new Error(`Unsupported SQL clause in predicate: "${rest}"`);

    result = clause.candidate.holds(clause.match, record) && result;
    rest = rest.slice(clause.match[0].length).trim();
    if (rest.length === 0) break;
    if (!rest.startsWith("AND ")) throw new Error(`Unsupported SQL connective in predicate: "${rest}"`);
    rest = rest.slice("AND ".length).trim();
  }

  return result;
};

describe("schema-definition", () => {
  describe("NPS and CSAT bucket predicates (ENG-3147)", () => {
    // `value_number` is an unbounded numeric — the API schema puts no integer or range bound on it,
    // and both ingest paths parse it with Number.parseFloat. So a bucket set that only covers the
    // integers of the documented scale leaves gaps, and a value in a gap still counts in the score's
    // denominator: two records of 6.5 and 8.5 produced "NPS Average 7.5" beside "NPS Score 0".
    // The buckets must therefore partition the whole number line, not just the scale.
    const NPS_BUCKETS = ["promoterCount", "passiveCount", "detractorCount"];
    const CSAT_BUCKETS = ["csatSatisfiedCount", "csatNeutralCount", "csatDissatisfiedCount"];

    // One table per scale: the boundary values and the one bucket each must land in. Both the
    // per-value cases and the score-denominator invariants below read their values from here, so
    // there is a single list to extend when a new boundary is worth covering.
    const NPS_BUCKET_CASES: [number, string][] = [
      [-1, "detractorCount"],
      [0, "detractorCount"],
      [6, "detractorCount"],
      [6.5, "detractorCount"],
      [7, "passiveCount"],
      [8, "passiveCount"],
      [8.5, "passiveCount"],
      [9, "promoterCount"],
      [10, "promoterCount"],
      [11, "promoterCount"],
    ];
    const CSAT_BUCKET_CASES: [number, string][] = [
      [0, "csatDissatisfiedCount"],
      [1, "csatDissatisfiedCount"],
      [2, "csatDissatisfiedCount"],
      [2.5, "csatDissatisfiedCount"],
      [3, "csatNeutralCount"],
      [3.5, "csatNeutralCount"],
      [4, "csatSatisfiedCount"],
      [5, "csatSatisfiedCount"],
      [6, "csatSatisfiedCount"],
    ];

    const NPS_VALUES = NPS_BUCKET_CASES.map(([value]) => value);
    const CSAT_VALUES = CSAT_BUCKET_CASES.map(([value]) => value);

    const bucketPredicate = (model: CubeDefinition, measure: string): string => {
      const filters = model.measures[measure]?.filters ?? [];
      expect(filters).toHaveLength(1);
      return filters[0].sql.replace(/\s+/g, " ").trim();
    };

    /** The `COUNT(CASE WHEN … THEN 1 END)` arms of a score measure, deduplicated. */
    const scoreArms = (model: CubeDefinition, measure: string): Set<string> => {
      const sql = model.measures[measure]?.sql ?? "";
      const arms = [...sql.matchAll(/COUNT\(CASE WHEN ([\s\S]+?) THEN 1 END\)/g)].map(([, arm]) =>
        arm.replace(/\s+/g, " ").trim()
      );
      expect(arms.length).toBeGreaterThan(0);
      return new Set(arms);
    };

    const matchingBuckets = (model: CubeDefinition, buckets: string[], record: CubeRecord): string[] =>
      buckets.filter((measure) => evaluateSqlPredicate(bucketPredicate(model, measure), record));

    /** The `WHEN … THEN '<token>'` arms of the valueBand CASE, keyed by the band token. */
    const bandArms = (model: CubeDefinition): Record<string, string> => {
      const sql = (model.dimensions.valueBand?.sql ?? "").replace(/\s+/g, " ");
      return Object.fromEntries(
        [...sql.matchAll(/WHEN (.+?) THEN '([a-z]+)'/g)].map(([, predicate, token]) => [
          token,
          predicate.trim(),
        ])
      );
    };

    /** The band the CASE assigns: the first arm that holds, as Postgres evaluates it. */
    const bandFor = (model: CubeDefinition, record: CubeRecord): string | null =>
      Object.entries(bandArms(model)).find(([, predicate]) => evaluateSqlPredicate(predicate, record))?.[0] ??
      null;

    const BAND_OF_BUCKET: Record<string, string> = {
      promoterCount: "promoter",
      passiveCount: "passive",
      detractorCount: "detractor",
      csatSatisfiedCount: "satisfied",
      csatNeutralCount: "neutral",
      csatDissatisfiedCount: "dissatisfied",
    };

    describe.each([
      ["docker", dockerCubeSchemaPath],
      ["helm chart", chartCubeSchemaPath],
    ])("%s cube schema", (_label, schemaPath) => {
      const model = evaluateCubeSchema(schemaPath);

      test.each(NPS_BUCKET_CASES)("an NPS value of %p falls in exactly one bucket", (value, expected) => {
        expect(matchingBuckets(model, NPS_BUCKETS, { fieldType: "nps", value })).toEqual([expected]);
      });

      test.each(CSAT_BUCKET_CASES)("a CSAT value of %p falls in exactly one bucket", (value, expected) => {
        expect(matchingBuckets(model, CSAT_BUCKETS, { fieldType: "csat", value })).toEqual([expected]);
      });

      test("no bucket claims a dismissed answer or another field type", () => {
        expect(matchingBuckets(model, NPS_BUCKETS, { fieldType: "nps", value: null })).toEqual([]);
        expect(matchingBuckets(model, CSAT_BUCKETS, { fieldType: "csat", value: null })).toEqual([]);
        // A CSAT 5 must not be counted as an NPS detractor, nor an NPS 2 as CSAT dissatisfied.
        expect(matchingBuckets(model, NPS_BUCKETS, { fieldType: "csat", value: 5 })).toEqual([]);
        expect(matchingBuckets(model, CSAT_BUCKETS, { fieldType: "nps", value: 2 })).toEqual([]);
      });

      test("everything npsScore divides by lands in exactly one NPS bucket", () => {
        // The defect this pins: the denominator counted every answered record while the numerator
        // arms covered only part of the line, so a gap value dragged the score toward 0.
        const denominator = [...scoreArms(model, "npsScore")].find((arm) => arm.includes("IS NOT NULL"));
        expect(denominator).toBeDefined();

        for (const value of NPS_VALUES) {
          const record: CubeRecord = { fieldType: "nps", value };
          expect({
            value,
            counted: evaluateSqlPredicate(denominator ?? "", record),
            buckets: matchingBuckets(model, NPS_BUCKETS, record).length,
          }).toEqual({ value, counted: true, buckets: 1 });
        }
      });

      test("everything csatScore divides by lands in exactly one CSAT bucket", () => {
        const denominator = [...scoreArms(model, "csatScore")].find((arm) => arm.includes("IS NOT NULL"));
        expect(denominator).toBeDefined();

        for (const value of CSAT_VALUES) {
          const record: CubeRecord = { fieldType: "csat", value };
          expect({
            value,
            counted: evaluateSqlPredicate(denominator ?? "", record),
            buckets: matchingBuckets(model, CSAT_BUCKETS, record).length,
          }).toEqual({ value, counted: true, buckets: 1 });
        }
      });

      test("npsScore counts the same promoters and detractors as the bucket measures", () => {
        // The partition above is proven on the `*Count` filters; the score has its predicates
        // written out a second time inline, and only this ties the two copies together.
        expect(scoreArms(model, "npsScore")).toEqual(
          new Set([
            bucketPredicate(model, "promoterCount"),
            bucketPredicate(model, "detractorCount"),
            "TBL.field_type = 'nps' AND TBL.value_number IS NOT NULL",
          ])
        );
      });

      test("valueBand assigns each band with the same predicate as its bucket measure (ENG-3331)", () => {
        // A band written out a second time could drift from its *Count measure, and a breakdown by
        // band would then disagree with the promoter/passive/detractor counts beside it.
        expect(bandArms(model)).toEqual(
          Object.fromEntries(
            Object.entries(BAND_OF_BUCKET).map(([bucket, band]) => [band, bucketPredicate(model, bucket)])
          )
        );
      });

      test.each([
        ...NPS_BUCKET_CASES.map(([value, bucket]) => ["nps", value, bucket] as const),
        ...CSAT_BUCKET_CASES.map(([value, bucket]) => ["csat", value, bucket] as const),
      ])("valueBand puts a %s value of %p in the band of %s", (fieldType, value, bucket) => {
        expect(bandFor(model, { fieldType, value })).toBe(BAND_OF_BUCKET[bucket]);
      });

      test("valueBand leaves unanswered records and other field types without a band", () => {
        expect(bandFor(model, { fieldType: "nps", value: null })).toBeNull();
        expect(bandFor(model, { fieldType: "csat", value: null })).toBeNull();
        expect(bandFor(model, { fieldType: "text", value: 9 })).toBeNull();
        expect(bandFor(model, { fieldType: "ces", value: 5 })).toBeNull();
      });

      test("npsCount counts exactly the records npsScore divides by", () => {
        expect(bucketPredicate(model, "npsCount")).toBe(
          "TBL.field_type = 'nps' AND TBL.value_number IS NOT NULL"
        );
        expect(scoreArms(model, "npsScore")).toContain(bucketPredicate(model, "npsCount"));
      });

      test("csatScore counts the same satisfied responses as the bucket measure", () => {
        expect(scoreArms(model, "csatScore")).toEqual(
          new Set([
            bucketPredicate(model, "csatSatisfiedCount"),
            "TBL.field_type = 'csat' AND TBL.value_number IS NOT NULL",
          ])
        );
      });

      // Each of these measures describes its own predicate, and that sentence is written twice —
      // once in the Cube schema, once as the chart picker's copy in FEEDBACK_FIELDS. Editing one
      // copy and not the other is how "score 0-6" survived a predicate that no longer said 0-6.
      // Scoped to the bucket and score measures on purpose: the rest of the two description sets
      // deliberately diverge, because the picker's copy is written for a chart builder (it says
      // "Value (Option)" and "empty") while the schema's is written for the SQL model ("valueId",
      // "NULL"). `toStartWith` rather than equality, because the two score measures append a
      // "NULL when there are no answered…" sentence that the picker has no room for.
      test.each([
        "npsScore",
        "npsCount",
        "promoterCount",
        "passiveCount",
        "detractorCount",
        "csatScore",
        "csatSatisfiedCount",
        "csatNeutralCount",
        "csatDissatisfiedCount",
      ])("%s describes the same bucket in the schema and the chart picker", (measure) => {
        const pickerDescription = FEEDBACK_FIELDS.measures.find(
          (m) => m.id === `FeedbackRecords.${measure}`
        )?.description;
        expect(pickerDescription).toBeTruthy();

        // Sliced rather than `startsWith` so a drifted string fails with a diff of the two copies.
        const schemaDescription = model.measures[measure]?.description ?? "";
        expect(schemaDescription.slice(0, (pickerDescription ?? "").length)).toBe(pickerDescription);
      });
    });

    describe("the SQL predicate translator those assertions rest on", () => {
      test("reads the comparison forms the schema uses, the pre-fix BETWEEN included", () => {
        const between = "TBL.field_type = 'nps' AND TBL.value_number BETWEEN 7 AND 8";
        expect(evaluateSqlPredicate(between, { fieldType: "nps", value: 7 })).toBe(true);
        expect(evaluateSqlPredicate(between, { fieldType: "nps", value: 6.5 })).toBe(false);
        expect(evaluateSqlPredicate(between, { fieldType: "csat", value: 7 })).toBe(false);

        const halfOpen = "TBL.value_number >= 7 AND TBL.value_number < 9";
        expect(evaluateSqlPredicate(halfOpen, { fieldType: "nps", value: 8.5 })).toBe(true);
        expect(evaluateSqlPredicate(halfOpen, { fieldType: "nps", value: 9 })).toBe(false);

        expect(evaluateSqlPredicate("TBL.value_number = 3", { fieldType: "csat", value: 3.5 })).toBe(false);
        expect(evaluateSqlPredicate("TBL.value_number < 3", { fieldType: "csat", value: null })).toBe(false);
        expect(evaluateSqlPredicate("TBL.value_number IS NOT NULL", { fieldType: "csat", value: null })).toBe(
          false
        );
      });

      test("throws on a clause it cannot read rather than reporting an empty bucket", () => {
        expect(() =>
          evaluateSqlPredicate("TBL.value_number IN (1, 2)", { fieldType: "nps", value: 1 })
        ).toThrow(/Unsupported SQL clause/);
        expect(() =>
          evaluateSqlPredicate("TBL.value_number >= 7 OR TBL.value_number < 3", {
            fieldType: "nps",
            value: 1,
          })
        ).toThrow(/Unsupported SQL connective/);
      });
    });
  });
});
