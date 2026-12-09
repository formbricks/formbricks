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
  ZV3CreateSurveyInvitesBody,
  ZV3PatchSurveyInviteBody,
  ZV3SurveyInviteParams,
  ZV3SurveyInvitesParams,
} from "./schemas";

vi.mock("server-only", () => ({}));

const OPERATIONS = [
  "getSurveyInvitesV3",
  "createSurveyInvitesV3",
  "getSurveyInviteV3",
  "updateSurveyInviteV3",
  "deleteSurveyInviteV3",
  "revokeSurveyInviteV3",
];

/**
 * The survey invite route schemas against the contract. They wrap the generated ones with a NULL-byte
 * refinement only, which JSON Schema can't show, so a wrapper that weakened a field would surface here.
 */
describe("the survey invite route schemas match the contract", () => {
  const bundle = readBundle();

  test.each([
    ["CreateSurveyInvitesRequest", ZV3CreateSurveyInvitesBody],
    ["PatchSurveyInviteRequest", ZV3PatchSurveyInviteBody],
  ])("%s is its contract schema", (name, schema) => {
    expect(diffAgainstSpec(bundle, { $ref: `#/components/schemas/${name}` }, schema)).toEqual([]);
  });

  /** OpenAPI can't close a parameter list; the routes refuse unknown ones, which is the only difference. */
  test.each([
    ["getSurveyInvitesV3", ZV3SurveyInvitesParams],
    ["createSurveyInvitesV3", ZV3SurveyInvitesParams],
    ["getSurveyInviteV3", ZV3SurveyInviteParams],
    ["updateSurveyInviteV3", ZV3SurveyInviteParams],
    ["deleteSurveyInviteV3", ZV3SurveyInviteParams],
    ["revokeSurveyInviteV3", ZV3SurveyInviteParams],
  ] as const)("%s path parameters match the contract, closed", (operationId, schema) => {
    const spec = parametersAsObjectSchema(bundle, operationId, "path");
    expect(spec).toBeDefined();
    if (spec) {
      expect(diffAgainstSpec(bundle, spec, schema)).toEqual([
        { path: "$", attr: "closed", spec: false, zod: true },
      ]);
    }
  });

  const components = new Map<string, z.ZodType>([
    ...Object.entries(generated as Record<string, unknown>).flatMap(([name, value]) =>
      value instanceof z.ZodType && name.startsWith("z") ? [[name.slice(1), value] as const] : []
    ),
    ["CreateSurveyInvitesRequest", ZV3CreateSurveyInvitesBody],
    ["PatchSurveyInviteRequest", ZV3PatchSurveyInviteBody],
  ]);
  const examples = collectOperationExamples(bundle, new Set(OPERATIONS));

  test.each(examples.map((example) => [example.label, example] as const))(
    "the contract example %s parses through the schemas",
    (_label, example) => {
      const result = validatorFor(example.schema, components).safeParse(example.value);
      expect(result.error?.issues ?? []).toEqual([]);
    }
  );
});
