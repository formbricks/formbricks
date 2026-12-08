import yaml from "js-yaml";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * ENG-2620. Schemathesis's `response_headers_conformance` only fails a response for a header the spec
 * marks `required: true`; an optional header is checked only when it happens to be present. So the
 * check is only as strong as these declarations: a header the v3 wrapper always sends must be required
 * in the contract, or a handler that stops sending it still passes the contract job.
 */

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const bundle = yaml.load(read("docs/api-v3-reference/openapi.yml")) as JsonObject;

const resolve = (value: unknown): unknown => {
  let current = value;
  while (isObject(current) && typeof current.$ref === "string") {
    current = current.$ref
      .replace(/^#\//, "")
      .split("/")
      .reduce<unknown>((node, key) => (isObject(node) ? node[key] : undefined), bundle);
  }
  return current;
};

const METHODS = new Set(["get", "put", "post", "delete", "patch", "head", "options", "trace"]);

/** Every documented response, with the headers it declares, resolved through `$ref`s. */
const responses = Object.entries(bundle.paths as JsonObject).flatMap(([path, item]) =>
  Object.entries(item as JsonObject)
    .filter(([method]) => METHODS.has(method))
    .flatMap(([method, operation]) =>
      Object.entries((operation as JsonObject).responses as JsonObject).map(([status, response]) => {
        const headers = (resolve(response) as JsonObject).headers;
        return {
          name: `${method.toUpperCase()} ${path} ${status}`,
          status,
          headers: isObject(headers)
            ? Object.fromEntries(Object.entries(headers).map(([key, header]) => [key, resolve(header)]))
            : {},
        };
      })
    )
);

/** Responses that declare `header` but leave it optional, so the contract job cannot catch its absence. */
const optionalDeclarations = (header: string, statuses?: (status: string) => boolean): string[] =>
  responses
    .filter((response) => !statuses || statuses(response.status))
    .filter((response) => header in response.headers)
    .filter((response) => (response.headers[header] as JsonObject).required !== true)
    .map((response) => response.name);

describe("v3 contract response headers", () => {
  test("the bundle documents responses with headers", () => {
    // Guards the walk: an empty list would make every assertion below pass vacuously.
    expect(responses.filter((response) => "X-Request-Id" in response.headers).length).toBeGreaterThan(100);
  });

  // `ensureRequestIdHeader` in apps/web/app/api/v3/lib/api-wrapper.ts adds it to every response.
  test("X-Request-Id is required wherever it is documented", () => {
    expect(optionalDeclarations("X-Request-Id")).toEqual([]);
  });

  // success-response.ts and problem-response.ts set it on every response they build.
  test("Cache-Control is required wherever it is documented", () => {
    expect(optionalDeclarations("Cache-Control")).toEqual([]);
  });

  // `createdResponse` takes the location as a required option.
  test("Location is required on every documented 201", () => {
    expect(optionalDeclarations("Location", (status) => status === "201")).toEqual([]);
  });

  // The wrapper adds the Bearer challenge to every 401 on API-key routes (`withBearerChallenge`).
  test("WWW-Authenticate is required on every 401 that documents it", () => {
    expect(optionalDeclarations("WWW-Authenticate", (status) => status === "401")).toEqual([]);
  });
});

test("the contract job runs the response header check", () => {
  const workflow = read(".github/workflows/api-v3-contract-tests.yml");
  const checks = /--checks\s+(\S+)/.exec(workflow)?.[1].split(",");

  expect(checks).toEqual(
    expect.arrayContaining([
      "not_a_server_error",
      "status_code_conformance",
      "content_type_conformance",
      "response_schema_conformance",
      "response_headers_conformance",
    ])
  );
});
