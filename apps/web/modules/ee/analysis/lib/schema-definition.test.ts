import type { TFunction } from "i18next";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test } from "vitest";
import {
  FEEDBACK_FIELDS,
  MEASURE_GROUP_ORDER,
  formatCubeColumnHeader,
  getFieldById,
  getFilterOperatorsForType,
  getTranslatedFieldDescription,
  getTranslatedFieldLabel,
  isRatioMeasure,
  isSelectableValueDimension,
} from "./schema-definition";
import { TOPIC_FIELDS } from "./topic-field-definitions";

const chartCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../charts/formbricks/cube/schema/FeedbackRecords.js", import.meta.url)
);
const dockerCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../docker/cube/schema/FeedbackRecords.js", import.meta.url)
);

const readChartCubeSchema = (): string => readFileSync(chartCubeSchemaPath, "utf8");
const readDockerCubeSchema = (): string => readFileSync(dockerCubeSchemaPath, "utf8");
const getCubeMemberName = (id: string): string => id.replace("FeedbackRecords.", "");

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

describe("schema-definition", () => {
  describe("getFilterOperatorsForType", () => {
    test("returns string operators", () => {
      const ops = getFilterOperatorsForType("string");
      expect(ops).toContain("equals");
      expect(ops).toContain("contains");
      expect(ops).toContain("set");
    });

    test("returns number operators", () => {
      const ops = getFilterOperatorsForType("number");
      expect(ops).toContain("gt");
      expect(ops).toContain("gte");
      expect(ops).toContain("lt");
      expect(ops).toContain("lte");
    });

    test("returns time operators", () => {
      const ops = getFilterOperatorsForType("time");
      expect(ops).toContain("equals");
      expect(ops).toContain("set");
    });
  });

  describe("getFieldById", () => {
    test("returns dimension by id", () => {
      const field = getFieldById("FeedbackRecords.sourceType");
      expect(field).toBeDefined();
      expect(field?.label).toBe("Source Type");
      expect(field?.type).toBe("string");
    });

    test("returns measure by id", () => {
      const field = getFieldById("FeedbackRecords.count");
      expect(field).toBeDefined();
      expect(field?.label).toBe("Feedback Records");
    });

    test("returns undefined for unknown id", () => {
      expect(getFieldById("Unknown.field")).toBeUndefined();
    });
  });

  describe("formatCubeColumnHeader", () => {
    test("extracts granularity label for time dimension key", () => {
      expect(formatCubeColumnHeader("FeedbackRecords.collectedAt.day")).toBe("Day");
      expect(formatCubeColumnHeader("FeedbackRecords.collectedAt.month")).toBe("Month");
    });

    test("returns field label for known dimension/measure", () => {
      expect(formatCubeColumnHeader("FeedbackRecords.sourceType")).toBe("Source Type");
      expect(formatCubeColumnHeader("FeedbackRecords.count")).toBe("Feedback Records");
    });

    test("converts last segment to title case for unknown keys", () => {
      expect(formatCubeColumnHeader("Some.camelCaseKey")).toBe("Camel Case Key");
    });

    test("handles key with no dots", () => {
      expect(formatCubeColumnHeader("singleKey")).toBe("Single Key");
    });

    test("heads an embedded-data member with its key's own name when the server named it", () => {
      const plan = "FeedbackRecords.ed_plan_64879f7d";
      expect(formatCubeColumnHeader(plan, undefined, { [plan]: "Plan (EU)" })).toBe("Plan (EU)");
      // Other keys are untouched by the map.
      expect(formatCubeColumnHeader("FeedbackRecords.count", undefined, { [plan]: "Plan" })).toBe(
        "Feedback Records"
      );
    });
  });

  describe("FEEDBACK_FIELDS", () => {
    test("keeps the embedded-key discovery member queryable in both Cube deployments", () => {
      for (const path of [chartCubeSchemaPath, dockerCubeSchemaPath]) {
        expect(evaluateCubeSchema(path).dimensions.embeddedDataKey.public).toBe(true);
      }
    });

    test("exposes CSAT, CES, NPS, rating and universal measures", () => {
      const ids = FEEDBACK_FIELDS.measures.map((m) => m.id);
      expect(ids).toEqual(
        expect.arrayContaining([
          "FeedbackRecords.count",
          "FeedbackRecords.uniqueRespondents",
          "FeedbackRecords.uniqueResponses",
          "FeedbackRecords.npsScore",
          "FeedbackRecords.npsAverage",
          "FeedbackRecords.csatScore",
          "FeedbackRecords.csatAverage",
          "FeedbackRecords.csatSatisfiedCount",
          "FeedbackRecords.csatCount",
          "FeedbackRecords.cesAverage",
          "FeedbackRecords.cesCount",
          "FeedbackRecords.ratingAverage",
          "FeedbackRecords.ratingCount",
        ])
      );
      expect(ids).not.toContain("FeedbackRecords.averageScore");
    });

    test("every measure has a valid UX group", () => {
      for (const m of FEEDBACK_FIELDS.measures) {
        expect(MEASURE_GROUP_ORDER).toContain(m.group);
      }
    });

    test("labels buckets with the 'Domain: Detail' scheme", () => {
      // `group` only exists on measures, so look the ids up in the measures list directly.
      const getMeasureById = (id: string) => FEEDBACK_FIELDS.measures.find((m) => m.id === id);

      expect(getFieldById("FeedbackRecords.joyCount")?.label).toBe("Emotion: Joy");
      expect(getFieldById("FeedbackRecords.veryPositiveCount")?.label).toBe("Sentiment: Very positive");
      expect(getFieldById("FeedbackRecords.promoterCount")?.label).toBe("NPS: Promoters");
      expect(getMeasureById("FeedbackRecords.promoterCount")?.group).toBe("count");
      expect(getMeasureById("FeedbackRecords.npsAverage")?.group).toBe("average");
      expect(getMeasureById("FeedbackRecords.npsScore")?.group).toBe("score");
    });

    test("classifies scores and averages as ratios, and counts as additive", () => {
      // Drives two decisions that must not diverge: whether an empty bucket means 0 or "no value",
      // and whether per-group values may be folded into one.
      expect(isRatioMeasure("FeedbackRecords.npsScore")).toBe(true);
      expect(isRatioMeasure("FeedbackRecords.csatScore")).toBe(true);
      expect(isRatioMeasure("FeedbackRecords.npsAverage")).toBe(true);
      expect(isRatioMeasure("FeedbackRecords.sentimentAverage")).toBe(true);

      expect(isRatioMeasure("FeedbackRecords.count")).toBe(false);
      expect(isRatioMeasure("FeedbackRecords.promoterCount")).toBe(false);
      expect(isRatioMeasure("FeedbackRecords.uniqueRespondents")).toBe(false);

      // Not a measure, and not in the schema at all: both keep the additive default.
      expect(isRatioMeasure("FeedbackRecords.sourceName")).toBe(false);
      expect(isRatioMeasure("FeedbackRecords.notAMeasure")).toBe(false);
    });

    test("only exposes members present in the deployed Cube schema", () => {
      const chartCubeSchema = readChartCubeSchema();
      const exposedMembers = [...FEEDBACK_FIELDS.measures, ...FEEDBACK_FIELDS.dimensions].map(({ id }) =>
        getCubeMemberName(id)
      );

      for (const member of exposedMembers) {
        expect(chartCubeSchema).toContain(`    ${member}: {`);
      }
    });

    test("exposes topic fields present in the deployed Cube schema (ENG-6989)", () => {
      const chartCubeSchema = readChartCubeSchema();
      for (const { id } of TOPIC_FIELDS) {
        expect(chartCubeSchema).toContain(`    ${getCubeMemberName(id)}: {`);
      }
    });

    test("keeps the Helm and Docker Cube schemas in sync", () => {
      expect(readChartCubeSchema()).toBe(readDockerCubeSchema());
    });
  });

  describe("Response context (ENG-1555 metadata)", () => {
    const metadataDimensionIds = [
      "FeedbackRecords.metadataSource",
      "FeedbackRecords.metadataUrl",
      "FeedbackRecords.metadataBrowser",
      "FeedbackRecords.metadataOs",
      "FeedbackRecords.metadataDevice",
      "FeedbackRecords.metadataCountry",
      "FeedbackRecords.metadataAction",
      "FeedbackRecords.metadataFinished",
      "FeedbackRecords.metadataDurationSeconds",
      "FeedbackRecords.metadataEndingId",
      "FeedbackRecords.metadataSurveyType",
    ];

    test("exposes one dimension per key the ingestion allowlist writes", () => {
      const dimensionIds = FEEDBACK_FIELDS.dimensions.map((d) => d.id);
      expect(dimensionIds).toEqual(expect.arrayContaining(metadataDimensionIds));
    });

    test("types the two non-text keys as their own types rather than strings", () => {
      // The filter UI picks its operators off this type, so a boolean typed as a string would offer
      // `contains` on true/false and no gt/lt on the duration.
      expect(getFieldById("FeedbackRecords.metadataFinished")?.type).toBe("boolean");
      expect(getFieldById("FeedbackRecords.metadataDurationSeconds")?.type).toBe("number");
    });

    test("members exist in both deployed Cube schemas", () => {
      const dockerSchema = readDockerCubeSchema();
      const chartSchema = readChartCubeSchema();

      for (const id of metadataDimensionIds) {
        expect(dockerSchema).toContain(`    ${getCubeMemberName(id)}: {`);
        expect(chartSchema).toContain(`    ${getCubeMemberName(id)}: {`);
      }
    });

    test("reads the non-text keys through a guard instead of a bare cast", () => {
      // `metadata` is free-form jsonb any writer can fill, so a bare ::boolean / ::double precision
      // on a malformed value fails the whole chart query rather than that one row. The digit bounds
      // are part of the guard: an unbounded digit run still reads as a number but overflows or
      // underflows double precision, which raises 22003 for the whole query.
      for (const schema of [readDockerCubeSchema(), readChartCubeSchema()]) {
        expect(schema).toContain("LOWER(${CUBE}.metadata->>'finished') IN ('true', 'false')");
        expect(schema).toContain(
          "metadata->>'duration_seconds' ~ '\\\\A-?[0-9]{1,15}(\\\\.[0-9]{1,6})?\\\\Z'"
        );
      }
    });

    test("keeps every member's SQL free of JS replacement specials", () => {
      // Cube splices a member's SQL into its filter templates with String.prototype.replace, where
      // that SQL is the *replacement* argument — so `$'`, `` $` ``, `$&`, `$<name>`, `$1` and `$$`
      // are expansion tokens rather than literals there. A regex ending in `$'` is the easy way to
      // hit this: it swallowed the closing quote, spliced ` IS NULL` inside the string literal, and
      // turned `set` / `notSet` on metadataDurationSeconds into an HTTP 400. `$$` is the quiet one —
      // it collapses to a single `$` instead of erroring, so a dollar-quoted body would come out
      // subtly rewritten rather than rejected. Assert the class, not one pattern, and read it off
      // the evaluated model rather than the file text so a member added later cannot sidestep it.
      const REPLACEMENT_SPECIAL = /\$(['`&$]|<|\d)/;

      for (const path of [dockerCubeSchemaPath, chartCubeSchemaPath]) {
        const captured = evaluateCubeSchema(path);

        const members = [
          ...Object.entries(captured.dimensions ?? {}),
          ...Object.entries(captured.measures ?? {}),
        ];
        expect(members.length).toBeGreaterThan(0);

        const offenders = members
          .filter(
            ([, definition]) => typeof definition.sql === "string" && REPLACEMENT_SPECIAL.test(definition.sql)
          )
          .map(([name]) => name);
        expect(offenders).toEqual([]);
      }
    });

    test("offers a value pick-list for the low-cardinality keys only", () => {
      for (const id of [
        "FeedbackRecords.metadataSource",
        "FeedbackRecords.metadataSurveyType",
        "FeedbackRecords.metadataBrowser",
        "FeedbackRecords.metadataOs",
        "FeedbackRecords.metadataDevice",
        "FeedbackRecords.metadataCountry",
        "FeedbackRecords.metadataAction",
        "FeedbackRecords.metadataEndingId",
      ]) {
        expect(isSelectableValueDimension(id)).toBe(true);
      }
      // One bucket per path: a pick-list of URLs is the valueText problem again.
      expect(isSelectableValueDimension("FeedbackRecords.metadataUrl")).toBe(false);
    });

    test("labels resolve to i18n keys rather than the raw dimension id", () => {
      const t = ((key: string) => key) as unknown as TFunction;

      for (const id of metadataDimensionIds) {
        expect(getTranslatedFieldLabel(id, t)).toMatch(/^workspace\.analysis\.charts\.field_label_/);
      }
    });

    test("translates the descriptions that carry a chart-building caveat", () => {
      const t = ((key: string) => key) as unknown as TFunction;

      expect(getTranslatedFieldDescription("FeedbackRecords.metadataFinished", "fallback", t)).toBe(
        "workspace.analysis.charts.field_description_completed"
      );
      expect(getTranslatedFieldDescription("FeedbackRecords.metadataDurationSeconds", "fallback", t)).toBe(
        "workspace.analysis.charts.field_description_time_to_complete"
      );
    });
  });
});
