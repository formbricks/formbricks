import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { expect } from "vitest";

export interface CubeMember {
  sql?: string;
  description?: string;
  filters?: { sql: string }[];
  public?: boolean;
}

export const chartCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../../charts/formbricks/cube/schema/FeedbackRecords.js", import.meta.url)
);
export const dockerCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../../docker/cube/schema/FeedbackRecords.js", import.meta.url)
);

export const readChartCubeSchema = (): string => readFileSync(chartCubeSchemaPath, "utf8");
export const readDockerCubeSchema = (): string => readFileSync(dockerCubeSchemaPath, "utf8");

export interface CubeDefinition {
  sql?: string;
  dimensions: Record<string, CubeMember>;
  measures: Record<string, CubeMember>;
}

/**
 * Stands in for Cube's filter parameters: every filter is present, with its member's name as the value. A
 * filter is handed a column to compare, or a function that writes the comparison.
 */
const FILTER_PARAMS = {
  FeedbackRecords: new Proxy(
    {},
    {
      get: (_, member) => ({
        filter: (to: string | ((value: string) => string)) =>
          typeof to === "string" ? `${to} = ${String(member)}` : to(String(member)),
      }),
    }
  ),
};

/**
 * Runs a deployed Cube schema file for real and hands back the model it defines, with `${CUBE}`
 * resolved to the table alias `TBL`. Reading the evaluated model rather than the file text is what
 * keeps these assertions honest: a member added or renamed later cannot sidestep them.
 */
export const evaluateCubeSchema = (path: string, cubeName = "FeedbackRecords"): CubeDefinition => {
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
    FILTER_PARAMS,
    COMPILE_CONTEXT: { securityContext: {} },
    require: () => cubeConfig,
    asyncModule: (define: () => unknown) => {
      void define();
    },
    cube: (name: string, definition: CubeDefinition) => {
      if (name === cubeName) captured = definition;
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
  // A member built by a helper carries its SQL as a function of the table alias, as Cube accepts it.
  for (const measure of Object.values(captured.measures ?? {}) as {
    sql?: string | ((alias: string, filterParams: unknown) => string);
  }[]) {
    if (typeof measure.sql === "function") measure.sql = measure.sql("TBL", FILTER_PARAMS);
  }
  return captured;
};

export const bucketPredicate = (model: CubeDefinition, measure: string): string => {
  const filters = model.measures[measure]?.filters ?? [];
  expect(filters).toHaveLength(1);
  return filters[0].sql.replace(/\s+/g, " ").trim();
};

/** The `WHEN … THEN '<token>'` arms of the valueBand CASE, keyed by the band token. */
export const bandArms = (model: CubeDefinition): Record<string, string> => {
  const sql = (model.dimensions.valueBand?.sql ?? "").replace(/\s+/g, " ");
  return Object.fromEntries(
    [...sql.matchAll(/WHEN (.+?) THEN '([a-z]+)'/g)].map(([, predicate, token]) => [token, predicate.trim()])
  );
};

export const BAND_OF_BUCKET: Record<string, string> = {
  promoterCount: "promoter",
  passiveCount: "passive",
  detractorCount: "detractor",
  csatSatisfiedCount: "satisfied",
  csatNeutralCount: "neutral",
  csatDissatisfiedCount: "dissatisfied",
};
