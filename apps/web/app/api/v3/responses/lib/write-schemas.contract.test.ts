import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import * as generated from "@formbricks/api-v3-schemas";
import {
  EXPECTED_UNENFORCED,
  collectOperationExamples,
  diffAgainstSpec,
  parametersAsObjectSchema,
  readBundle,
  unenforcedKey,
  validatorFor,
} from "@formbricks/api-v3-schemas/testing";
import { MAX_RESPONSE_DATA_KEYS, MAX_RESPONSE_DATA_VALUES } from "@formbricks/types/responses";
import {
  V3_RESPONSE_MAX_EMBEDDED_DATA_KEYS,
  ZV3BatchDeleteResponsesBody,
  ZV3BatchDeleteResponsesQuery,
  ZV3BatchSetResponsesOutcomeBody,
  ZV3BatchSetResponsesOutcomeQuery,
  ZV3CreateResponseBody,
  ZV3PatchResponseBody,
  ZV3ResponseIdParams,
  ZV3ResponseValidationRequestBody,
} from "./schemas";

vi.mock("server-only", () => ({}));

/**
 * The caps live twice: as the constants above, and as `maxProperties` / `maxItems` in the contract.
 * The request shapes are generated from the contract, but these keywords are exactly the ones the
 * generator cannot carry, so the numbers are refinements here — and nothing but these tests ties a
 * constant to the bound the contract publishes.
 *
 * Read as text rather than parsed as YAML: the values under test are literals, so a regex is enough
 * and it avoids adding a parser to the unit suite. Same approach as `mcp-oauth-resource-seed.test.ts`.
 */
describe("ResponseDataMap contract bounds match the schema", () => {
  const schema = (name: string): string =>
    readFileSync(
      resolve(process.cwd(), `../../docs/api-v3-reference/src/components/schemas/${name}.yml`),
      "utf8"
    );

  const declared = (name: string, keyword: string): number[] =>
    [...schema(name).matchAll(new RegExp(`${keyword}:\\s*(\\d+)`, "g"))].map((match) => Number(match[1]));

  test("the key cap is published as maxProperties on the input map", () => {
    // The map's own cap is the first maxProperties in the file; the matrix value's cap is the second.
    expect(declared("ResponseDataMapInput", "maxProperties")[0]).toBe(MAX_RESPONSE_DATA_KEYS);
  });

  test("the value caps are published for both the array and the matrix shapes", () => {
    expect(declared("ResponseDataMapInput", "maxItems")).toEqual([MAX_RESPONSE_DATA_VALUES]);
    expect(declared("ResponseDataMapInput", "maxProperties").slice(1)).toEqual([MAX_RESPONSE_DATA_VALUES]);
  });

  /**
   * The bounds are enforced by the request schema only. `ResponseDataMap` is what the read returns,
   * and other write paths cap it per request at most — so a stored response can carry
   * more than these bounds allow, and publishing them on the read shape would make
   * `GET /api/v3/responses/{responseId}` describe payloads it actually returns as invalid. Putting
   * them there is the mistake this guards, because nothing else would fail: the Zod bounds are
   * request-side already, so the contract would simply lie until a big enough stored response met a
   * response-validating client.
   */
  test("the read map publishes no bounds — stored data may exceed what a v3 write accepts", () => {
    expect(declared("ResponseDataMap", "maxProperties")).toEqual([]);
    expect(declared("ResponseDataMap", "maxItems")).toEqual([]);
  });

  /**
   * The input composes the read map and adds bounds. It must not restate which value shapes are
   * allowed: a second copy of that `oneOf` would go stale the moment the read union gained a shape,
   * and the failure is silent in the worse direction — the write schema would start rejecting a value
   * the read schema hands out, while every bound still looked correct. Bounding by `if/then` on the
   * two shapes that have a cardinality keeps one source of truth for the union.
   */
  /**
   * `embeddedData` and `ttc` are the other two element-keyed maps on this body, and both are stored.
   * They carry the same key cap, so the contract has to publish it in the same place — these two are
   * request-only schemas (`ResponseResource` names `ResponseEmbeddedDataInput` in prose but does not
   * `$ref` it), so the bound sits on them directly rather than needing an input split.
   */
  test.each([
    ["ResponseEmbeddedDataInput", "embeddedData", V3_RESPONSE_MAX_EMBEDDED_DATA_KEYS],
    ["ResponseTtcMap", "ttc", MAX_RESPONSE_DATA_KEYS],
  ])("%s publishes the key cap the schema enforces on %s", (file, _field, cap) => {
    expect(declared(file, "maxProperties")).toEqual([cap]);
  });

  test("the input map bounds the read map without re-declaring its value union", () => {
    const input = schema("ResponseDataMapInput");
    // Comments are stripped first: the prose above the bounds explains why the union is *not* restated
    // here, and naming `oneOf` to say so must not trip the check that no `oneOf` is declared.
    const declarations = input
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");

    expect(input).toContain("$ref: ./ResponseDataMap.yml");
    expect(declarations).not.toContain("oneOf:");
  });
});

/**
 * `data` was capped first; these are the other two stored, element-keyed maps on the same body.
 * `embeddedData` matters most: an unmatched name is echoed back in both `name` and `reason` of its own
 * `invalid_params` entry, so uncapped it turns a large request into a larger rejection.
 */
describe("the other element-keyed maps carry the same key cap", () => {
  const body = (extra: Record<string, unknown>) => ({
    surveyId: "clct0000000000000000000001",
    finished: false,
    data: {},
    ...extra,
  });
  const keys = (n: number, value: unknown) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, value]));

  test.each([
    ["embeddedData", "v", V3_RESPONSE_MAX_EMBEDDED_DATA_KEYS],
    ["ttc", 1, MAX_RESPONSE_DATA_KEYS],
  ])("%s accepts the cap and refuses one more", (field, value, cap) => {
    const at = ZV3CreateResponseBody.safeParse(body({ [field]: keys(cap, value) }));
    const over = ZV3CreateResponseBody.safeParse(body({ [field]: keys(cap + 1, value) }));

    expect(at.success).toBe(true);
    expect(over.success).toBe(false);
    expect(over.error?.issues[0].path).toEqual([field]);
  });
});

/**
 * The generated request shapes cannot enforce `uniqueItems`, `minProperties`/`maxProperties` or the
 * `if/then` value caps, so the package pins each such constraint (`EXPECTED_UNENFORCED`) and names
 * this module as its enforcer. Every pin needs a counterexample here that the route schema rejects at
 * the right path; the set comparison makes a new pin fail until someone writes one.
 */
describe("every constraint the generator cannot express is enforced here", () => {
  const ID = "clrs1234567890123456789012";
  const keys = (n: number, value: unknown) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, value]));
  const tooManyValues = Array.from({ length: MAX_RESPONSE_DATA_VALUES + 1 }, () => "v");
  const tooManyRows = keys(MAX_RESPONSE_DATA_VALUES + 1, "col");
  const createBody = (extra: Record<string, unknown>) => ({
    surveyId: ID,
    finished: false,
    data: {},
    ...extra,
  });

  type TCase = { schema: z.ZodType; input: unknown; path: (string | number)[] };
  const createData = (data: unknown): TCase => ({
    schema: ZV3CreateResponseBody,
    input: createBody({ data }),
    path: ["data"],
  });
  const CASES: Record<string, TCase[]> = {
    "BatchDeleteResponsesRequest $.ids uniqueItems": [
      { schema: ZV3BatchDeleteResponsesBody, input: { ids: [ID, ID] }, path: ["ids"] },
    ],
    "BatchSetResponsesOutcomeRequest $.ids uniqueItems": [
      {
        schema: ZV3BatchSetResponsesOutcomeBody,
        input: { ids: [ID, ID], outcome: "lowQuality" },
        path: ["ids"],
      },
    ],
    "CreateResponseRequest $.data maxProperties": [createData(keys(MAX_RESPONSE_DATA_KEYS + 1, "a"))],
    "CreateResponseRequest $.data{} conditional": [
      { ...createData({ q: tooManyValues }), path: ["data", "q"] },
      { ...createData({ q: tooManyRows }), path: ["data", "q"] },
    ],
    "CreateResponseRequest $.embeddedData maxProperties": [
      {
        schema: ZV3CreateResponseBody,
        input: createBody({ embeddedData: keys(V3_RESPONSE_MAX_EMBEDDED_DATA_KEYS + 1, "v") }),
        path: ["embeddedData"],
      },
    ],
    "CreateResponseRequest $.tags uniqueItems": [
      { schema: ZV3CreateResponseBody, input: createBody({ tags: [ID, ID] }), path: ["tags"] },
    ],
    "CreateResponseRequest $.ttc maxProperties": [
      {
        schema: ZV3CreateResponseBody,
        input: createBody({ ttc: keys(MAX_RESPONSE_DATA_KEYS + 1, 1) }),
        path: ["ttc"],
      },
    ],
    "PatchResponseRequest $ minProperties": [{ schema: ZV3PatchResponseBody, input: {}, path: [] }],
    "PatchResponseRequest $.data maxProperties": [
      {
        schema: ZV3PatchResponseBody,
        input: { data: keys(MAX_RESPONSE_DATA_KEYS + 1, "a") },
        path: ["data"],
      },
    ],
    "PatchResponseRequest $.data{} conditional": [
      { schema: ZV3PatchResponseBody, input: { data: { q: tooManyValues } }, path: ["data", "q"] },
      { schema: ZV3PatchResponseBody, input: { data: { q: tooManyRows } }, path: ["data", "q"] },
    ],
    "PatchResponseRequest $.embeddedData maxProperties": [
      {
        schema: ZV3PatchResponseBody,
        input: { embeddedData: keys(V3_RESPONSE_MAX_EMBEDDED_DATA_KEYS + 1, "v") },
        path: ["embeddedData"],
      },
    ],
    // The input maps are only ever parsed inside a body, so their pins are proven through one.
    "ResponseDataMapInput $ maxProperties": [createData(keys(MAX_RESPONSE_DATA_KEYS + 1, "a"))],
    "ResponseDataMapInput ${} conditional": [{ ...createData({ q: tooManyValues }), path: ["data", "q"] }],
    "ResponseEmbeddedDataInput $ maxProperties": [
      {
        schema: ZV3CreateResponseBody,
        input: createBody({ embeddedData: keys(V3_RESPONSE_MAX_EMBEDDED_DATA_KEYS + 1, "v") }),
        path: ["embeddedData"],
      },
    ],
    "ResponseTtcMap $ maxProperties": [
      {
        schema: ZV3CreateResponseBody,
        input: createBody({ ttc: keys(MAX_RESPONSE_DATA_KEYS + 1, 1) }),
        path: ["ttc"],
      },
    ],
    "ValidateResponseCreateRequest $ requiredAtRuntime": [
      { schema: ZV3ResponseValidationRequestBody, input: { operation: "create" }, path: ["data"] },
    ],
    "ValidateResponseRequest $|operation=create requiredAtRuntime": [
      { schema: ZV3ResponseValidationRequestBody, input: { operation: "create" }, path: ["data"] },
    ],
    "ValidateResponseRequest $|operation=patch requiredAtRuntime": [
      {
        schema: ZV3ResponseValidationRequestBody,
        input: { operation: "patch", responseId: ID },
        path: ["data"],
      },
    ],
    "ValidateResponsePatchRequest $ requiredAtRuntime": [
      {
        schema: ZV3ResponseValidationRequestBody,
        input: { operation: "patch", responseId: ID },
        path: ["data"],
      },
    ],
  };

  const pins = EXPECTED_UNENFORCED.filter(
    (pin) => pin.enforcedBy === "apps/web/app/api/v3/responses/lib/schemas.ts"
  );

  test("every pin this module enforces has a counterexample, and no counterexample is stale", () => {
    expect(Object.keys(CASES).sort()).toEqual(pins.map(unenforcedKey).sort());
  });

  test.each(
    Object.entries(CASES).flatMap(([key, cases]) => cases.map((c, i) => [`${key} #${i + 1}`, c] as const))
  )("%s is rejected at its path", (_key, { schema, input, path }) => {
    const result = schema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
  });
});

describe("the route schemas match the contract", () => {
  const bundle = readBundle();
  // A runtime-checked pin disappears once the refinement enforces it; only the structural ones remain,
  // because JSON Schema cannot show a refinement.
  const pinned = (schema: string) =>
    EXPECTED_UNENFORCED.filter((pin) => pin.schema === schema && pin.keyword !== "requiredAtRuntime")
      .map((pin) => `${pin.path} ${pin.keyword}`)
      .sort();

  /**
   * The refinement layer may only add what the contract states and the generator dropped. Diffing the
   * wrapped schema against the contract — not only the generated one — catches an override that
   * weakens a field, e.g. a refined `tags` that lost its `max(100)`.
   */
  test.each([
    ["CreateResponseRequest", ZV3CreateResponseBody],
    ["PatchResponseRequest", ZV3PatchResponseBody],
    ["BatchDeleteResponsesRequest", ZV3BatchDeleteResponsesBody],
    ["BatchSetResponsesOutcomeRequest", ZV3BatchSetResponsesOutcomeBody],
    ["ValidateResponseRequest", ZV3ResponseValidationRequestBody],
    // The envelope is a union, which the runtime required-key check does not enter; each arm is
    // compared on its own so the `data` presence rule is proven per variant.
    ["ValidateResponseCreateRequest", ZV3ResponseValidationRequestBody.options[0]],
    ["ValidateResponsePatchRequest", ZV3ResponseValidationRequestBody.options[1]],
  ])("%s differs only by its pinned constraints", (name, schema) => {
    const diffs = diffAgainstSpec(bundle, { $ref: `#/components/schemas/${name}` }, schema);
    expect(diffs.map((diff) => `${diff.path} ${diff.attr}`).sort()).toEqual(pinned(name));
  });

  /**
   * OpenAPI cannot close a parameter list, so the generated parameter objects strip unknown keys. The
   * routes refuse them instead — the only difference from the contract, and a deliberate one.
   */
  test.each([
    ["getResponseV3", "path", ZV3ResponseIdParams],
    ["batchDeleteResponsesV3", "query", ZV3BatchDeleteResponsesQuery],
    ["batchSetResponsesOutcomeV3", "query", ZV3BatchSetResponsesOutcomeQuery],
  ] as const)("%s %s parameters match the contract, closed", (operationId, location, schema) => {
    const spec = parametersAsObjectSchema(bundle, operationId, location);
    expect(spec && diffAgainstSpec(bundle, spec, schema)).toEqual([
      { path: "$", attr: "closed", spec: false, zod: true },
    ]);
  });

  const components = new Map<string, z.ZodType>([
    ...Object.entries(generated as Record<string, unknown>).flatMap(([name, value]) =>
      value instanceof z.ZodType && name.startsWith("z") ? [[name.slice(1), value] as const] : []
    ),
    ["CreateResponseRequest", ZV3CreateResponseBody],
    ["PatchResponseRequest", ZV3PatchResponseBody],
    ["BatchDeleteResponsesRequest", ZV3BatchDeleteResponsesBody],
    ["BatchSetResponsesOutcomeRequest", ZV3BatchSetResponsesOutcomeBody],
    ["ValidateResponseRequest", ZV3ResponseValidationRequestBody],
  ]);
  const requestExamples = collectOperationExamples(
    bundle,
    new Set([
      "createResponseV3",
      "updateResponseV3",
      "batchDeleteResponsesV3",
      "batchSetResponsesOutcomeV3",
      "validateResponseV3",
    ])
  ).filter((example) => example.label.includes(" request "));

  test.each(requestExamples.map((example) => [example.label, example] as const))(
    "the contract example %s parses through the route schema",
    (_label, example) => {
      const result = validatorFor(example.schema, components).safeParse(example.value);
      expect(result.error?.issues ?? []).toEqual([]);
    }
  );
});
