import {
  auditFlags,
  getCubeJsMock,
  mockGetAnswerQuestions,
  mockGetEmbeddedKeysForQuery,
  mockGetOrganization,
  mockLoad,
  mockQueueAuditEventWithoutRequest,
  mockTablePivot,
  scopedInput,
  stubResultSet,
} from "./__mocks__/cube-client-setup";
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

describe("executeTenantScopedQuery token claims", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    auditFlags.enabled = false;
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/formbricks?schema=public");
    vi.stubEnv("ENCRYPTION_KEY", "12345678901234567890123456789012");
    vi.stubEnv("HUB_API_URL", "https://hub.formbricks.local");
    vi.stubEnv("HUB_API_KEY", "test-hub-api-key");
    vi.stubEnv("CUBEJS_API_URL", "https://cube.example.com");
    vi.stubEnv("CUBEJS_API_SECRET", "cube-secret");
    mockLoad.mockResolvedValue(stubResultSet());
    mockGetOrganization.mockResolvedValue({ displayTimeZone: null });
    mockQueueAuditEventWithoutRequest.mockResolvedValue(undefined);
    mockTablePivot.mockReturnValue([]);
    mockGetEmbeddedKeysForQuery.mockResolvedValue(["plan", "région"]);
    mockGetAnswerQuestions.mockResolvedValue([
      { id: "q_delivery", label: "Delivery", kind: "choice", options: [] },
      { id: "q_feat", label: "Features", kind: "multi", options: [] },
      { id: "q_unused", label: "Unused", kind: "number", options: [] },
    ]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const signedClaims = async (): Promise<jwt.JwtPayload> => {
    const cubejs = await getCubeJsMock();
    return jwt.decode(cubejs.mock.calls[0][0]) as jwt.JwtPayload;
  };

  test("names the dataset's embedded keys and no answer kinds for a query without answer rules", async () => {
    const { executeTenantScopedQuery } = await import("./cube-client");
    await executeTenantScopedQuery(scopedInput);

    const claims = await signedClaims();
    expect(claims.edKeys).toEqual(["plan", "région"]);
    expect(claims).not.toHaveProperty("answerKinds");
    expect(mockGetEmbeddedKeysForQuery).toHaveBeenCalledWith(
      {
        datasetId: "frd-1",
        workspaceId: "workspace-1",
        organizationId: "organization-1",
        actor: { type: "user", id: "user-1" },
      },
      scopedInput.query
    );
    expect(mockGetAnswerQuestions).not.toHaveBeenCalled();
  });

  test("names the kind of exactly the questions the answer rules name", async () => {
    const { executeTenantScopedQuery } = await import("./cube-client");
    await executeTenantScopedQuery({
      ...scopedInput,
      query: {
        measures: ["FeedbackRecords.count"],
        filters: [
          { member: "FeedbackRecords.answer", operator: "equals", values: ["q_delivery:opt_late"] },
          { or: [{ member: "FeedbackRecords.answer", operator: "equals", values: ["q_feat:opt_a"] }] },
        ],
      },
    });

    expect((await signedClaims()).answerKinds).toEqual({ q_delivery: "choice", q_feat: "multi" });
    expect(mockGetAnswerQuestions).toHaveBeenCalledWith("workspace-1", "frd-1");
  });

  test("uses the keys it is given instead of the cached list, and omits an empty list", async () => {
    const { executeTenantScopedQuery } = await import("./cube-client");
    await executeTenantScopedQuery({ ...scopedInput, embeddedKeys: [] });

    expect(await signedClaims()).not.toHaveProperty("edKeys");
    expect(mockGetEmbeddedKeysForQuery).not.toHaveBeenCalled();
  });

  test("passes a refusal of the query's embedded keys through as it is, so the route can name it", async () => {
    const refusal = Object.assign(new Error("cannot be combined"), { name: "RareEmbeddedKeysConflictError" });
    mockGetEmbeddedKeysForQuery.mockRejectedValueOnce(refusal);
    const { CubeQueryError, executeTenantScopedQuery } = await import("./cube-client");

    const failure = executeTenantScopedQuery(scopedInput);
    await expect(failure).rejects.toBe(refusal);
    await expect(failure).rejects.not.toBeInstanceOf(CubeQueryError);
    expect(mockLoad).not.toHaveBeenCalled();
  });
});
