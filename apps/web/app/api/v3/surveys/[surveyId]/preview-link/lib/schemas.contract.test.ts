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
import { collectV3BodyFieldPaths } from "@/app/api/v3/lib/reference-roster";
import { ZV3SurveyPreviewLinkParams, ZV3UpdateSurveyPreviewLinkBody } from "./schemas";

vi.mock("server-only", () => ({}));

const OPERATIONS = ["getSurveyPreviewLinkV3", "updateSurveyPreviewLinkV3", "resetSurveyPreviewLinkV3"];

describe("the preview link route schemas match the contract", () => {
  const bundle = readBundle();

  test("the update body is its contract schema", () => {
    expect(
      diffAgainstSpec(
        bundle,
        { $ref: "#/components/schemas/UpdateSurveyPreviewLinkRequest" },
        ZV3UpdateSurveyPreviewLinkBody
      )
    ).toEqual([]);
  });

  /**
   * The reference roster (ENG-2861) in full: the body names nothing that must belong to the caller. A field
   * the contract grows fails here until someone says whether it does.
   */
  test("the update body takes `enabled` and no reference", () => {
    expect([...collectV3BodyFieldPaths([ZV3UpdateSurveyPreviewLinkBody])]).toEqual([["enabled", false]]);
  });

  /** OpenAPI can't close a parameter list; the routes refuse unknown ones, which is the only difference. */
  test.each(OPERATIONS)("%s path parameters match the contract, closed", (operationId) => {
    const spec = parametersAsObjectSchema(bundle, operationId, "path");
    expect(spec && diffAgainstSpec(bundle, spec, ZV3SurveyPreviewLinkParams)).toEqual([
      { path: "$", attr: "closed", spec: false, zod: true },
    ]);
  });

  const components = new Map<string, z.ZodType>(
    Object.entries(generated as Record<string, unknown>).flatMap(([name, value]) =>
      value instanceof z.ZodType && name.startsWith("z") ? [[name.slice(1), value] as const] : []
    )
  );
  const examples = collectOperationExamples(bundle, new Set(OPERATIONS));

  test.each(examples.map((example) => [example.label, example] as const))(
    "the contract example %s parses through the schemas",
    (_label, example) => {
      const result = validatorFor(example.schema, components).safeParse(example.value);
      expect(result.error?.issues ?? []).toEqual([]);
    }
  );
});
