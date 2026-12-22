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
