import { createRequire } from "node:module";

process.env.CUBEJS_API_SECRET = process.env.CUBEJS_API_SECRET || "cube-secret";

export type TEmbeddedDimensionSpec = {
  key: string;
  name: string;
  equalsName: string;
  numberName: string;
  normalizedName: string;
  valueSql: string;
  keyLiteral: string;
};

export const securityContext = {
  tenantId: "frd-1",
  feedbackDirectoryId: "frd-1",
  workspaceId: "workspace-1",
  organizationId: "organization-1",
  userId: "user-1",
  scope: "xm:cube:query",
  source: "v3.charts.data",
  jti: "request-1",
};

export const TENANT_FILTER = { member: "FeedbackRecords.tenantId", operator: "equals", values: ["frd-1"] };
export const ANSWER_KINDS = { q_delivery: "choice", q_feat: "multi", q_nps: "number" };

const require = createRequire(import.meta.url);
export const cubeConfigPath = require.resolve("../../../../../../../../docker/cube/cube.js");

/** The deployed Cube config, loaded for real; it reads the secret above when it loads. */
export const cubeConfig = require(cubeConfigPath) as {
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
