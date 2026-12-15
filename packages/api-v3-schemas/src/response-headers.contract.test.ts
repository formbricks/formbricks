import { describe, expect, test } from "vitest";
import { type JsonObject, type JsonValue, isJsonObject, readBundle, resolvePointer } from "./testing";

/**
 * ENG-2620. Schemathesis's `response_headers_conformance` (on in the v3 contract job) fails a response
 * only for a header the spec marks `required: true`; an optional header is checked only when it happens
 * to be present. So the check is as strong as these declarations: a header the v3 routes always send
 * must be required here, or a handler that stops sending it still passes the contract job.
 */

const bundle = readBundle();

const deref = (value: JsonValue | undefined): JsonValue | undefined => {
  let node = value;
  for (let hops = 0; hops < 64 && isJsonObject(node) && typeof node.$ref === "string"; hops++) {
    node = resolvePointer(bundle, node.$ref);
  }
  return node;
};

const METHODS = new Set(["get", "put", "post", "delete", "patch", "head", "options", "trace"]);

type TDocumentedResponse = { name: string; status: string; headers: Record<string, JsonObject> };

/** Every documented response, with the headers it declares, resolved through `$ref`s. */
const responses: TDocumentedResponse[] = Object.entries(bundle.paths as JsonObject).flatMap(([path, item]) =>
  Object.entries(item as JsonObject)
    .filter(([method]) => METHODS.has(method))
    .flatMap(([method, operation]) =>
      Object.entries((operation as JsonObject).responses as JsonObject).map(([status, response]) => {
        const headers = (deref(response) as JsonObject).headers;
        return {
          name: `${method.toUpperCase()} ${path} ${status}`,
          status,
          headers: isJsonObject(headers)
            ? Object.fromEntries(
                Object.entries(headers).map(([key, header]) => [key, deref(header) as JsonObject])
              )
            : {},
        };
      })
    )
);

/** Responses that declare `header` but leave it optional, so the contract job cannot catch its absence. */
const optionalDeclarations = (header: string, status?: string): string[] =>
  responses
    .filter((response) => status === undefined || response.status === status)
    .filter((response) => header in response.headers && response.headers[header].required !== true)
    .map((response) => response.name);

describe("v3 contract response headers", () => {
  test("the bundle documents responses with headers", () => {
    // Guards the walk: an empty list would make every assertion below pass vacuously.
    expect(responses.filter((response) => "X-Request-Id" in response.headers).length).toBeGreaterThan(100);
  });

  // The v3 response builders (success-response.ts, problem-response.ts) set it, and the wrapper's
  // `ensureRequestIdHeader` adds it to any handler response that lacks one.
  test("X-Request-Id is required wherever it is documented", () => {
    expect(optionalDeclarations("X-Request-Id")).toEqual([]);
  });

  // Every v3 response builder sets `private, no-store`, the value that keeps responses out of shared
  // caches. Requiring the header alone would still pass a `public` cache, so the value is pinned too.
  test("Cache-Control is required and pinned to private, no-store wherever it is documented", () => {
    expect(optionalDeclarations("Cache-Control")).toEqual([]);
    const unpinned = responses
      .filter((response) => "Cache-Control" in response.headers)
      .filter((response) => {
        const schema = response.headers["Cache-Control"].schema;
        return !isJsonObject(schema) || JSON.stringify(schema.enum) !== JSON.stringify(["private, no-store"]);
      })
      .map((response) => response.name);
    expect(unpinned).toEqual([]);
  });

  // `createdResponse` takes the location as a required option.
  test("Location is required on every documented 201", () => {
    expect(optionalDeclarations("Location", "201")).toEqual([]);
  });

  // The wrapper adds the Bearer challenge to every 401 outside session-only routes (`withBearerChallenge`);
  // session-only operations document `V3UnauthorizedSession`, which declares no challenge.
  test("WWW-Authenticate is required on every 401 that documents it", () => {
    expect(optionalDeclarations("WWW-Authenticate", "401")).toEqual([]);
  });
});
