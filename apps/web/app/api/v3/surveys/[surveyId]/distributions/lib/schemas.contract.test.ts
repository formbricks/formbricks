import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import * as generated from "@formbricks/api-v3-schemas";
import {
  collectOperationExamples,
  diffAgainstSpec,
  parametersAsObjectSchema,
  readBundle,
  validatorFor,
} from "@formbricks/api-v3-schemas/testing";
import {
  ZV3CreateDistributionBody,
  ZV3PatchDistributionBody,
  ZV3SurveyDistributionParams,
  ZV3SurveyDistributionsParams,
} from "./schemas";

vi.mock("server-only", () => ({}));

const ITEM_OPERATIONS = [
  "getSurveyDistributionV3",
  "updateSurveyDistributionV3",
  "deleteSurveyDistributionV3",
  "publishSurveyDistributionV3",
  "pauseSurveyDistributionV3",
  "resumeSurveyDistributionV3",
  "archiveSurveyDistributionV3",
  "unarchiveSurveyDistributionV3",
] as const;
const OPERATIONS = ["getSurveyDistributionsV3", "createSurveyDistributionV3", ...ITEM_OPERATIONS];

/**
 * The distribution route schemas against the contract. They wrap the generated ones with a NULL-byte
 * refinement only, which JSON Schema can't show, so a wrapper that weakened a field would surface here.
 */
describe("the distribution route schemas match the contract", () => {
  const bundle = readBundle();

  test.each([
    ["CreateDistributionRequest", ZV3CreateDistributionBody],
    ["PatchDistributionRequest", ZV3PatchDistributionBody],
  ])("%s is its contract schema", (name, schema) => {
    expect(diffAgainstSpec(bundle, { $ref: `#/components/schemas/${name}` }, schema)).toEqual([]);
  });

  /** OpenAPI can't close a parameter list; the routes refuse unknown ones, which is the only difference. */
  test.each([
    ["getSurveyDistributionsV3", ZV3SurveyDistributionsParams],
    ["createSurveyDistributionV3", ZV3SurveyDistributionsParams],
    ...ITEM_OPERATIONS.map((operationId) => [operationId, ZV3SurveyDistributionParams] as const),
  ] as const)("%s path parameters match the contract, closed", (operationId, schema) => {
    const spec = parametersAsObjectSchema(bundle, operationId, "path");
    expect(spec && diffAgainstSpec(bundle, spec, schema)).toEqual([
      { path: "$", attr: "closed", spec: false, zod: true },
    ]);
  });

  const components = new Map<string, z.ZodType>([
    ...Object.entries(generated as Record<string, unknown>).flatMap(([name, value]) =>
      value instanceof z.ZodType && name.startsWith("z") ? [[name.slice(1), value] as const] : []
    ),
    ["CreateDistributionRequest", ZV3CreateDistributionBody],
    ["PatchDistributionRequest", ZV3PatchDistributionBody],
  ]);
  const examples = collectOperationExamples(bundle, new Set(OPERATIONS));

  test("the contract has examples to check", () => {
    expect(examples.length).toBeGreaterThan(0);
  });

  test.each(examples.map((example) => [example.label, example] as const))(
    "the contract example %s parses through the schemas",
    (_label, example) => {
      const result = validatorFor(example.schema, components).safeParse(example.value);
      expect(result.error?.issues ?? []).toEqual([]);
    }
  );
});
