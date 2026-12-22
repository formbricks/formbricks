import { type TEmbeddedDimensionSpec, securityContext } from "./__mocks__/cube-query-rewrite-fixtures";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const require = createRequire(import.meta.url);
const cubeConfigPath = require.resolve("../../../../../../../docker/cube/cube.js");
const chartCubeConfigPath = require.resolve("../../../../../../../charts/formbricks/cube/cube.js");
const cubeSchemaPath = require.resolve("../../../../../../../docker/cube/schema/FeedbackRecords.js");

const cubeConfig = require(cubeConfigPath) as {
  queryRewrite: (
    query: Record<string, unknown>,
    context: { securityContext?: Record<string, unknown> }
  ) => Record<string, unknown>;
  contextToAppId: (context: { securityContext?: Record<string, unknown> }) => string;
  compilerCacheSize?: number;
  maxCompiledMembers?: number;
  getEmbeddedDimensionSpecs: (compileContext: {
    securityContext?: Record<string, unknown>;
  }) => TEmbeddedDimensionSpec[];
  getEmbeddedContainmentSql: (keyLiteral: string, values: string[]) => string;
  getEmbeddedKeys: (securityContext?: Record<string, unknown>) => string[];
  toSafeSqlStringLiteral: (value: string) => string;
  toSafeNumericSql: (textSql: string) => string;
  ANSWER_FILTER_ALIAS_COUNT: number;
};
const { queryRewrite } = cubeConfig;

describe("cube queryRewrite", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("rejects queries without tenant security context", () => {
    expect(() => queryRewrite({ measures: ["FeedbackRecords.count"] }, {})).toThrow(
      /missing tenantId security context/
    );

    const logPayload = vi.mocked(console.log).mock.calls[0][0];
    const parsed = JSON.parse(logPayload);
    expect(parsed).toMatchObject({
      type: "audit",
      event: "cube.query",
      status: "failure",
      errorName: "Error",
      errorMessage: "Cube query rejected: missing tenantId security context",
    });
  });

  test("rejects Cube startup without an API secret", () => {
    const originalSecret = process.env.CUBEJS_API_SECRET;
    delete process.env.CUBEJS_API_SECRET;
    delete require.cache[cubeConfigPath];

    expect(() => {
      require(cubeConfigPath);
    }).toThrow(/CUBEJS_API_SECRET is required to run Cube/);

    process.env.CUBEJS_API_SECRET = originalSecret || "cube-secret";
    delete require.cache[cubeConfigPath];
  });

  test("rejects queries without a rewrite context", () => {
    expect(() =>
      queryRewrite(
        { measures: ["FeedbackRecords.count"] },
        undefined as unknown as { securityContext?: Record<string, unknown> }
      )
    ).toThrow(/missing tenantId security context/);
  });

  test("rejects queries missing audit identity claims", () => {
    expect(() =>
      queryRewrite(
        { measures: ["FeedbackRecords.count"] },
        { securityContext: { ...securityContext, organizationId: undefined } }
      )
    ).toThrow(/missing organizationId security context/);
  });

  test("rejects queries without the Cube query scope", () => {
    expect(() =>
      queryRewrite(
        { measures: ["FeedbackRecords.count"] },
        { securityContext: { ...securityContext, scope: "other:scope" } }
      )
    ).toThrow(/invalid Cube query scope/);
  });

  // ENG-6582: a query runs for a user or for an API key, never both and never nobody, and the audit line
  // names which — so a key's query is never attributed to a person.
  test("attributes a query carrying an apiKeyId to that API key", () => {
    const { userId: _userId, ...withoutUser } = securityContext;

    queryRewrite(
      { measures: ["FeedbackRecords.count"] },
      { securityContext: { ...withoutUser, apiKeyId: "key-1" } }
    );

    const parsed = JSON.parse(vi.mocked(console.log).mock.calls[0][0]);
    expect(parsed).toMatchObject({ status: "success", actor: { type: "apiKey", id: "key-1" } });
    expect(parsed).not.toHaveProperty("userId");
  });

  test("rejects a token naming both a user and an API key", () => {
    expect(() =>
      queryRewrite(
        { measures: ["FeedbackRecords.count"] },
        { securityContext: { ...securityContext, apiKeyId: "key-1" } }
      )
    ).toThrow(/userId and apiKeyId security context are mutually exclusive/);
  });

  test("rejects a token naming neither a user nor an API key", () => {
    const { userId: _userId, ...withoutUser } = securityContext;

    expect(() =>
      queryRewrite({ measures: ["FeedbackRecords.count"] }, { securityContext: withoutUser })
    ).toThrow(/missing userId or apiKeyId security context/);
  });

  test("rejects a blank actor claim rather than falling back to the other one", () => {
    expect(() =>
      queryRewrite(
        { measures: ["FeedbackRecords.count"] },
        { securityContext: { ...securityContext, userId: "  ", apiKeyId: "key-1" } }
      )
    ).toThrow(/mutually exclusive/);
    expect(() =>
      queryRewrite(
        { measures: ["FeedbackRecords.count"] },
        { securityContext: { ...securityContext, userId: "  " } }
      )
    ).toThrow(/missing userId security context/);
  });

  test("rejects mismatched tenant and feedback directory claims", () => {
    expect(() =>
      queryRewrite(
        { measures: ["FeedbackRecords.count"] },
        { securityContext: { ...securityContext, feedbackDirectoryId: "frd-2" } }
      )
    ).toThrow(/tenantId\/feedbackDirectoryId mismatch/);
  });

  test("rejects caller-supplied tenant filters", () => {
    expect(() =>
      queryRewrite(
        {
          measures: ["FeedbackRecords.count"],
          filters: [{ member: "FeedbackRecords.tenantId", operator: "equals", values: ["workspace-2"] }],
        },
        { securityContext }
      )
    ).toThrow(/tenant filters are enforced by Cube/);
  });

  test("logs sanitized failure audit metadata for rejected tenant filters", () => {
    expect(() =>
      queryRewrite(
        {
          measures: ["FeedbackRecords.count"],
          filters: [{ member: "FeedbackRecords.tenantId", operator: "equals", values: ["secret-value"] }],
        },
        { securityContext }
      )
    ).toThrow(/tenant filters are enforced by Cube/);

    const logPayload = vi.mocked(console.log).mock.calls[0][0];
    const parsed = JSON.parse(logPayload);
    expect(parsed).toMatchObject({
      type: "audit",
      event: "cube.query",
      status: "failure",
      tenantId: "frd-1",
      feedbackDirectoryId: "frd-1",
      workspaceId: "workspace-1",
      organizationId: "organization-1",
      actor: { type: "user", id: "user-1" },
      requestId: "request-1",
      source: "v3.charts.data",
      errorName: "Error",
    });
    expect(parsed.members).toContain("FeedbackRecords.tenantId");
    expect(logPayload).not.toContain("secret-value");
  });

  test("rejects deprecated dimension tenant filters", () => {
    expect(() =>
      queryRewrite(
        {
          measures: ["FeedbackRecords.count"],
          filters: [{ dimension: "FeedbackRecords.tenantId", operator: "equals", values: ["workspace-2"] }],
        },
        { securityContext }
      )
    ).toThrow(/tenant filters are enforced by Cube/);
  });

  test("rejects nested caller-supplied tenant filters", () => {
    expect(() =>
      queryRewrite(
        {
          measures: ["FeedbackRecords.count"],
          filters: [
            {
              or: [
                { member: "FeedbackRecords.sourceType", operator: "equals", values: ["positive"] },
                { member: "FeedbackRecords.tenantId", operator: "equals", values: ["workspace-2"] },
              ],
            },
          ],
        },
        { securityContext }
      )
    ).toThrow(/tenant filters are enforced by Cube/);
  });

  test("rejects caller-supplied tenant members outside filters", () => {
    expect(() =>
      queryRewrite(
        {
          measures: ["FeedbackRecords.count"],
          dimensions: ["FeedbackRecords.tenantId"],
        },
        { securityContext }
      )
    ).toThrow(/tenant filters are enforced by Cube/);
  });

  test("rejects caller-supplied tenant members in order clauses", () => {
    expect(() =>
      queryRewrite(
        {
          measures: ["FeedbackRecords.count"],
          order: { "FeedbackRecords.tenantId": "asc" },
        },
        { securityContext }
      )
    ).toThrow(/tenant filters are enforced by Cube/);
  });

  test("appends the mandatory tenant filter from security context", () => {
    const query = {
      measures: ["FeedbackRecords.count"],
      filters: [{ member: "FeedbackRecords.sourceType", operator: "equals", values: ["positive"] }],
    };

    const rewrittenQuery = queryRewrite(query, { securityContext });

    expect(rewrittenQuery.filters).toEqual([
      // exact-match filters on string dimensions are redirected to the case-insensitive companion
      { member: "FeedbackRecords.sourceTypeNormalized", operator: "equals", values: ["positive"] },
      { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] },
    ]);
    expect(query.filters).toHaveLength(1);
  });

  test("rewrites equals on a string dimension to its case-insensitive companion", () => {
    const query = {
      measures: ["FeedbackRecords.count"],
      filters: [{ member: "FeedbackRecords.sourceName", operator: "equals", values: ["After-Match"] }],
    };

    const rewrittenQuery = queryRewrite(query, { securityContext });

    expect(rewrittenQuery.filters).toEqual([
      { member: "FeedbackRecords.sourceNameNormalized", operator: "equals", values: ["after-match"] },
      { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] },
    ]);
  });

  test("trims and lowercases values and handles notEquals", () => {
    const query = {
      measures: ["FeedbackRecords.count"],
      filters: [{ member: "FeedbackRecords.language", operator: "notEquals", values: ["  EN ", "De"] }],
    };

    const rewrittenQuery = queryRewrite(query, { securityContext });

    expect(rewrittenQuery.filters).toEqual([
      { member: "FeedbackRecords.languageNormalized", operator: "notEquals", values: ["en", "de"] },
      { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] },
    ]);
  });

  test("rewrites equals on a response-context dimension to its case-insensitive companion", () => {
    // A country arrives as "DE" from geo resolution but as "de" through a CSV import, and the
    // browser/device strings are whatever a user agent reported, so the metadata dimensions need
    // the same casing tolerance as the source ones.
    const query = {
      measures: ["FeedbackRecords.count"],
      filters: [{ member: "FeedbackRecords.metadataCountry", operator: "equals", values: [" DE "] }],
    };

    const rewrittenQuery = queryRewrite(query, { securityContext });

    expect(rewrittenQuery.filters).toEqual([
      { member: "FeedbackRecords.metadataCountryNormalized", operator: "equals", values: ["de"] },
      { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] },
    ]);
  });

  test("leaves the product-generated response-context dimensions unrewritten", () => {
    // metadataSurveyType and metadataEndingId hold values this product writes, so they have no
    // normalized companion and must pass through as the caller sent them.
    const query = {
      measures: ["FeedbackRecords.count"],
      filters: [{ member: "FeedbackRecords.metadataSurveyType", operator: "equals", values: ["link"] }],
    };

    const rewrittenQuery = queryRewrite(query, { securityContext });

    expect(rewrittenQuery.filters).toEqual([
      { member: "FeedbackRecords.metadataSurveyType", operator: "equals", values: ["link"] },
      { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] },
    ]);
  });

  test("keeps the page URL case-sensitive", () => {
    // Scheme and host are case-insensitive, the path is not: /Foo and /foo are two different pages,
    // so folding case here would silently merge them for an exact filter.
    const query = {
      measures: ["FeedbackRecords.count"],
      filters: [
        {
          member: "FeedbackRecords.metadataUrl",
          operator: "equals",
          values: ["https://example.test/Foo"],
        },
      ],
    };

    const rewrittenQuery = queryRewrite(query, { securityContext });

    expect(rewrittenQuery.filters).toEqual([
      { member: "FeedbackRecords.metadataUrl", operator: "equals", values: ["https://example.test/Foo"] },
      { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] },
    ]);
  });

  test("leaves contains and other substring operators untouched", () => {
    const query = {
      measures: ["FeedbackRecords.count"],
      filters: [{ member: "FeedbackRecords.sourceName", operator: "contains", values: ["After"] }],
    };

    const rewrittenQuery = queryRewrite(query, { securityContext });

    expect(rewrittenQuery.filters).toEqual([
      { member: "FeedbackRecords.sourceName", operator: "contains", values: ["After"] },
      { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] },
    ]);
  });

  test("does not rewrite equals on non-normalizable members (ids stay exact)", () => {
    const query = {
      measures: ["FeedbackRecords.count"],
      filters: [{ member: "FeedbackRecords.userId", operator: "equals", values: ["ABC-123"] }],
    };

    const rewrittenQuery = queryRewrite(query, { securityContext });

    expect(rewrittenQuery.filters).toEqual([
      { member: "FeedbackRecords.userId", operator: "equals", values: ["ABC-123"] },
      { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] },
    ]);
  });

  test("normalizes equals filters nested inside an or group", () => {
    const query = {
      measures: ["FeedbackRecords.count"],
      filters: [
        {
          or: [
            { member: "FeedbackRecords.sourceName", operator: "equals", values: ["After-Match"] },
            { member: "FeedbackRecords.sourceName", operator: "contains", values: ["Pre"] },
          ],
        },
      ],
    };

    const rewrittenQuery = queryRewrite(query, { securityContext });

    expect(rewrittenQuery.filters).toEqual([
      {
        or: [
          { member: "FeedbackRecords.sourceNameNormalized", operator: "equals", values: ["after-match"] },
          { member: "FeedbackRecords.sourceName", operator: "contains", values: ["Pre"] },
        ],
      },
      { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] },
    ]);
  });

  test("logs sanitized Cube audit metadata without raw filter values", () => {
    queryRewrite(
      {
        measures: ["FeedbackRecords.count"],
        filters: [{ member: "FeedbackRecords.sourceType", operator: "equals", values: ["secret-value"] }],
      },
      { securityContext }
    );

    const logPayload = vi.mocked(console.log).mock.calls[0][0];
    const parsed = JSON.parse(logPayload);
    expect(parsed).toMatchObject({
      type: "audit",
      event: "cube.query",
      status: "success",
      tenantId: "frd-1",
      feedbackDirectoryId: "frd-1",
      workspaceId: "workspace-1",
      organizationId: "organization-1",
      actor: { type: "user", id: "user-1" },
      requestId: "request-1",
      source: "v3.charts.data",
    });
    expect(parsed.members).toContain("FeedbackRecords.tenantId");
    expect(logPayload).not.toContain("secret-value");
  });

  // The Helm chart mounts charts/formbricks/cube/cube.js over the pod's config
  // (see charts/formbricks/templates/cube-configmap.yaml), so it must stay
  // byte-identical to the Docker copy this suite runs against — mirroring the
  // schema parity guard in schema-definition.test.ts.
  test("keeps the Helm and Docker Cube configs in sync", () => {
    expect(readFileSync(chartCubeConfigPath, "utf8")).toBe(readFileSync(cubeConfigPath, "utf8"));
  });

  test("rewrite map matches the *Normalized companion dimensions in the Cube schema", () => {
    const configSource = readFileSync(cubeConfigPath, "utf8");
    const schemaSource = readFileSync(cubeSchemaPath, "utf8");

    const mapEntries = [
      ...configSource.matchAll(/"FeedbackRecords\.(\w+)":\s*"FeedbackRecords\.(\w+)"/g),
    ].map(([, source, normalized]) => ({ source, normalized }));
    const schemaNormalizedDimensions = [...schemaSource.matchAll(/^ {6}(\w+Normalized): \{/gm)].map(
      ([, name]) => name
    );

    expect(mapEntries.length).toBeGreaterThan(0);
    for (const { source, normalized } of mapEntries) {
      expect(normalized).toBe(`${source}Normalized`);
    }
    expect(mapEntries.map(({ normalized }) => normalized).sort()).toEqual(
      [...schemaNormalizedDimensions].sort()
    );
  });
});
