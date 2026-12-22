import {
  auditFlags,
  getCubeJsMock,
  mockGetAnswerQuestions,
  mockGetEmbeddedKeysForQuery,
  mockGetOrganization,
  mockLoad,
  mockLoggerError,
  mockLoggerWarn,
  mockQueueAuditEventWithoutRequest,
  mockTablePivot,
  scopedInput,
  stubResultSet,
} from "./__mocks__/cube-client-setup";
import { createCubeTransport } from "./__mocks__/cube-transport.mock";
import type * as CubeClient from "@cubejs-client/core";
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getAuditRequestMetadata } from "@/modules/ee/audit-logs/lib/request-metadata";

describe("executeTenantScopedQuery", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.resetModules();
    auditFlags.enabled = true;
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/formbricks?schema=public");
    vi.stubEnv("ENCRYPTION_KEY", "12345678901234567890123456789012");
    vi.stubEnv("HUB_API_URL", "https://hub.formbricks.local");
    vi.stubEnv("HUB_API_KEY", "test-hub-api-key");
    vi.stubEnv("CUBEJS_API_URL", "https://cube.example.com");
    vi.stubEnv("CUBEJS_API_SECRET", "cube-secret");
    vi.stubEnv("CUBEJS_JWT_AUDIENCE", "formbricks-cube-test");
    vi.stubEnv("CUBEJS_JWT_ISSUER", "formbricks-web-test");
    vi.mocked(getAuditRequestMetadata).mockResolvedValue({
      ipAddress: "203.0.113.7",
      userAgent: "cube-test-agent",
    });
    mockLoad.mockResolvedValue(stubResultSet());
    mockGetOrganization.mockResolvedValue({ displayTimeZone: null });
    mockQueueAuditEventWithoutRequest.mockResolvedValue(undefined);
    mockTablePivot.mockReturnValue([{ id: "1", count: 42 }]);
    mockGetEmbeddedKeysForQuery.mockResolvedValue([]);
    mockGetAnswerQuestions.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("does not retry when the error is not about the injected measure", async () => {
    // A timeout or a failure in the chart's own members would fail again; retrying only doubles the
    // load on a Cube that is already struggling.
    mockLoad.mockRejectedValue(new Error("Query timeout of 60000ms exceeded"));
    const { executeTenantScopedQuery } = await import("./cube-client");
    await expect(
      executeTenantScopedQuery({ ...scopedInput, query: { measures: ["FeedbackRecords.npsScore"] } })
    ).rejects.toThrow(/Cube query failed/);
    expect(mockLoad).toHaveBeenCalledTimes(1);
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  test("does not retry a failed query that carried no response base", async () => {
    mockLoad.mockRejectedValue(new Error("boom"));
    const { executeTenantScopedQuery } = await import("./cube-client");
    await expect(
      executeTenantScopedQuery({ ...scopedInput, query: { measures: ["FeedbackRecords.count"] } })
    ).rejects.toThrow(/Cube query failed/);
    expect(mockLoad).toHaveBeenCalledTimes(1);
  });

  test("leaves a query with no single response base untouched", async () => {
    const { executeTenantScopedQuery } = await import("./cube-client");
    const query = { measures: ["FeedbackRecords.npsScore", "FeedbackRecords.count"] };
    await executeTenantScopedQuery({ ...scopedInput, query });
    expect(mockLoad).toHaveBeenCalledWith({ ...query, timezone: "UTC" }, expect.anything());
  });

  test("keeps a zero-activity day as 0 when every empty bucket was synthesized", async () => {
    const DAY = "FeedbackRecords.collectedAt.day";
    mockTablePivot.mockImplementation((pivotConfig?: { fillMissingDates?: boolean }) => {
      const real = [{ [DAY]: "2026-01-01", "FeedbackRecords.count": 12 }];
      if (pivotConfig?.fillMissingDates === false) return real;
      return [...real, { [DAY]: "2026-01-02", "FeedbackRecords.count": "__formbricks_null__" }];
    });

    const { executeTenantScopedQuery } = await import("./cube-client");
    const result = await executeTenantScopedQuery({
      ...scopedInput,
      query: {
        measures: ["FeedbackRecords.count"],
        timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", granularity: "day" }],
      },
    });

    expect(result).toEqual([
      { [DAY]: "2026-01-01", "FeedbackRecords.count": 12 },
      { [DAY]: "2026-01-02", "FeedbackRecords.count": 0 },
    ]);
  });

  test("still restores nulls for a time dimension used only as a filter, with no granularity", async () => {
    mockTablePivot.mockReturnValue([{ "FeedbackRecords.npsScore": "__formbricks_null__" }]);
    const { executeTenantScopedQuery } = await import("./cube-client");
    const result = await executeTenantScopedQuery({
      ...scopedInput,
      query: {
        measures: ["FeedbackRecords.npsScore"],
        timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", dateRange: "last 30 days" }],
      },
    });

    expect(mockTablePivot).toHaveBeenCalledWith({ fillWithValue: "__formbricks_null__" });
    expect(result).toEqual([{ "FeedbackRecords.npsScore": null }]);
  });

  test("leaves rows without a sentinel exactly as the pivot returned them", async () => {
    const rows = [{ "FeedbackRecords.count": 42 }];
    mockTablePivot.mockReturnValue(rows);
    const { executeTenantScopedQuery } = await import("./cube-client");
    const result = await executeTenantScopedQuery(scopedInput);

    expect(result).toEqual(rows);
  });

  test("does not cache tenant-bearing Cube clients or tokens", async () => {
    const { executeTenantScopedQuery } = await import("./cube-client");

    await executeTenantScopedQuery(scopedInput);
    await executeTenantScopedQuery({ ...scopedInput, feedbackDirectoryId: "frd-2" });

    const cubejs = await getCubeJsMock();
    expect(cubejs).toHaveBeenCalledTimes(2);
    expect(cubejs.mock.calls[0][0]).not.toBe(cubejs.mock.calls[1][0]);
  });

  test("rejects caller-supplied tenant filters before creating a Cube client", async () => {
    const { executeTenantScopedQuery } = await import("./cube-client");

    await expect(
      executeTenantScopedQuery({
        ...scopedInput,
        query: {
          measures: ["FeedbackRecords.count"],
          filters: [{ member: "FeedbackRecords.tenantId", operator: "equals", values: ["workspace-2"] }],
        },
      })
    ).rejects.toThrow(/Tenant filters are enforced by Cube/);

    const cubejs = await getCubeJsMock();
    expect(cubejs).not.toHaveBeenCalled();
    expect(mockQueueAuditEventWithoutRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "queried",
        targetType: "cubeQuery",
        requestMetadata: { ipAddress: "203.0.113.7", userAgent: "cube-test-agent" },
        status: "failure",
        newObject: expect.objectContaining({
          tenantId: "frd-1",
          feedbackDirectoryId: "frd-1",
          workspaceId: "workspace-1",
          query: expect.objectContaining({
            filterMembers: ["FeedbackRecords.tenantId"],
            filterCount: 1,
          }),
          errorName: "Error",
        }),
      })
    );
  });

  test("preserves API URL when it already contains /cubejs-api/v1", async () => {
    const fullUrl = "https://cube.example.com/cubejs-api/v1";
    vi.stubEnv("CUBEJS_API_URL", fullUrl);
    const { executeTenantScopedQuery } = await import("./cube-client");

    await executeTenantScopedQuery(scopedInput);

    const cubejs = await getCubeJsMock();
    expect(cubejs).toHaveBeenCalledWith(expect.any(String), {
      apiUrl: fullUrl,
      signal: expect.any(AbortSignal),
    });
  });

  test("fails at env validation when Cube env is missing", async () => {
    vi.unstubAllEnvs();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/formbricks?schema=public");
    vi.stubEnv("ENCRYPTION_KEY", "12345678901234567890123456789012");
    vi.stubEnv("HUB_API_URL", "https://hub.formbricks.local");
    vi.stubEnv("HUB_API_KEY", "test-hub-api-key");
    vi.stubEnv("CUBEJS_API_URL", undefined);
    vi.stubEnv("CUBEJS_API_SECRET", undefined);

    await expect(import("./cube-client")).rejects.toThrow("Invalid environment variables");
  });

  test("logs Cube runtime failures and returns a generic query execution error", async () => {
    mockLoad.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    const { CubeQueryError, executeTenantScopedQuery } = await import("./cube-client");

    const failure = executeTenantScopedQuery(scopedInput);
    await expect(failure).rejects.toThrow(
      "Cube query failed. Verify CUBEJS_API_URL and CUBEJS_API_SECRET, and ensure the Cube service is running."
    );
    await expect(failure).rejects.toBeInstanceOf(CubeQueryError);
    await expect(failure).rejects.toMatchObject({ timedOut: false });
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error), timedOut: false }),
      "Cube query failed"
    );
  });

  // ENG-6582: one deadline covers the whole load, every "Continue wait" poll included, and running out
  // of it surfaces as the same generic failure — never Cube's own error.
  test("gives every query one shared deadline and reports running out of it as a timeout", async () => {
    // Fake timers do not drive `AbortSignal.timeout`, so the deadline is handed a controller to fire.
    const deadline = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const { CUBE_QUERY_TIMEOUT_MS, executeTenantScopedQuery } = await import("./cube-client");
    const cubejs = await getCubeJsMock();
    mockLoad.mockImplementationOnce(() => {
      const { signal } = cubejs.mock.calls[0][1] as unknown as { signal: AbortSignal };
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Cube said: SELECT … timed out")));
      });
    });

    const failure = executeTenantScopedQuery(scopedInput);
    await vi.waitFor(() => expect(mockLoad).toHaveBeenCalled());
    deadline.abort(new DOMException("timed out", "TimeoutError"));

    await expect(failure).rejects.toMatchObject({ name: "CubeQueryError", timedOut: true });
    await expect(failure).rejects.not.toThrow(/SELECT/);
    expect(timeoutSpy).toHaveBeenCalledWith(CUBE_QUERY_TIMEOUT_MS);
  });

  test("attributes an API-key query to the key in the token and the audit event", async () => {
    const { executeTenantScopedQuery } = await import("./cube-client");

    await executeTenantScopedQuery({ ...scopedInput, actor: { type: "apiKey", id: "key-1" } });

    const cubejs = await getCubeJsMock();
    const payload = jwt.decode(cubejs.mock.calls[0][0]) as jwt.JwtPayload;
    expect(payload).toMatchObject({ apiKeyId: "key-1" });
    expect(payload).not.toHaveProperty("userId");
    expect(mockQueueAuditEventWithoutRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "key-1",
        userType: "api",
        newObject: expect.objectContaining({ actor: { type: "apiKey", id: "key-1" } }),
      })
    );
  });

  test("records sanitized audit metadata without raw filter values", async () => {
    const { executeTenantScopedQuery } = await import("./cube-client");

    await executeTenantScopedQuery({
      ...scopedInput,
      query: {
        measures: ["FeedbackRecords.count"],
        filters: [{ member: "FeedbackRecords.sourceType", operator: "equals", values: ["secret-value"] }],
      },
    });

    expect(mockQueueAuditEventWithoutRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "queried",
        targetType: "cubeQuery",
        requestMetadata: { ipAddress: "203.0.113.7", userAgent: "cube-test-agent" },
        newObject: expect.objectContaining({
          query: expect.objectContaining({
            filterMembers: ["FeedbackRecords.sourceType"],
            filterCount: 1,
          }),
        }),
      })
    );
    expect(JSON.stringify(mockQueueAuditEventWithoutRequest.mock.calls[0][0])).not.toContain("secret-value");
  });

  test("handles audit logging failures without failing the Cube query", async () => {
    mockQueueAuditEventWithoutRequest.mockRejectedValueOnce(new Error("audit unavailable"));
    const { executeTenantScopedQuery } = await import("./cube-client");

    await expect(executeTenantScopedQuery(scopedInput)).resolves.toEqual([{ id: "1", count: 42 }]);

    await vi.waitFor(() => {
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.any(Error),
        "Failed to queue Cube query audit event"
      );
    });
  });

  describe("time-bucket cap (ENG-6603)", () => {
    const hourly = "FeedbackRecords.collectedAt.hour";

    /** A real Cube result for an hourly count, echoing `dateRange` as Cube normalizes it. */
    const hourlyLoadResponse = (dateRange: [string, string] | undefined, hours: string[]) => {
      const query = {
        measures: ["FeedbackRecords.count"],
        timeDimensions: [
          {
            dimension: "FeedbackRecords.collectedAt",
            granularity: "hour",
            ...(dateRange ? { dateRange } : {}),
          },
        ],
      };
      return {
        queryType: "regularQuery",
        pivotQuery: { ...query, queryType: "regularQuery" },
        results: [
          {
            query,
            annotation: {
              measures: { "FeedbackRecords.count": { type: "number" } },
              dimensions: {},
              segments: {},
              timeDimensions: { [hourly]: { type: "time" } },
            },
            data: hours.map((hour) => ({
              [hourly]: hour,
              "FeedbackRecords.collectedAt": hour,
              "FeedbackRecords.count": "1",
            })),
          },
        ],
      };
    };

    const runHourly = async (loadResponse: unknown) => {
      const transport = createCubeTransport(loadResponse);
      const { CubeApi } = await vi.importActual<typeof CubeClient>("@cubejs-client/core");
      mockLoad.mockImplementationOnce((query: CubeClient.Query, options?: CubeClient.LoadMethodOptions) =>
        new CubeApi("token", { apiUrl: "https://cube.example.com/cubejs-api/v1", transport }).load(
          query,
          options
        )
      );
      const { executeTenantScopedQuery } = await import("./cube-client");
      return executeTenantScopedQuery({
        ...scopedInput,
        query: {
          measures: ["FeedbackRecords.count"],
          timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", granularity: "hour" }],
        },
      });
    };

    test("fills every empty bucket of a range within the cap", async () => {
      const rows = await runHourly(
        hourlyLoadResponse(
          ["2024-01-01T00:00:00.000", "2024-01-02T23:59:59.999"],
          ["2024-01-01T05:00:00.000"]
        )
      );

      expect(rows).toHaveLength(48);
      expect(mockLoggerWarn).not.toHaveBeenCalled();
    });

    test("returns only the real rows when the requested range spans more buckets than the cap", async () => {
      // 50 years by the hour is ~438,000 buckets; filled, it would build a row for each of them.
      const rows = await runHourly(
        hourlyLoadResponse(
          ["2000-01-01T00:00:00.000", "2049-12-31T23:59:59.999"],
          ["2024-01-01T05:00:00.000"]
        )
      );

      expect(rows).toEqual([{ [hourly]: "2024-01-01T05:00:00.000", "FeedbackRecords.count": 1 }]);
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ maxTimeBuckets: 10_000 }),
        "Chart query spans more time buckets than the cap; empty buckets are not filled"
      );
    });

    test("caps an all-time chart by the span of its rows", async () => {
      // No date range: the pivot fills from the earliest row to the latest, ~1.1 million hours here.
      const rows = await runHourly(
        hourlyLoadResponse(undefined, ["1900-01-01T00:00:00.000", "2024-01-01T05:00:00.000"])
      );

      expect(rows).toHaveLength(2);
    });
  });
});
