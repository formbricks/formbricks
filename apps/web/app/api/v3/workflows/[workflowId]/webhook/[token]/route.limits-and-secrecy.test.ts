import {
  ORGANIZATION_ID,
  OTHER_TOKEN,
  TOKEN,
  TooManyRequests,
  WORKFLOW_ID,
  call,
  flags,
  logLines,
  mocks,
  problem,
  sentryCalls,
  tokenHash,
  webhookWorkflow,
} from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { POST } from "./route";

describe("limits", () => {
  const limitBy = (namespace: string) =>
    mocks.applyRateLimit.mockImplementation((config: { namespace: string }) => {
      if (config.namespace === namespace) return Promise.reject(new TooManyRequests(42));
      return Promise.resolve({ allowed: true });
    });

  /** A Redis-free fixed window: counts per namespace and identifier, like the real limiter. */
  const countCalls = () => {
    const counts = new Map<string, number>();
    mocks.applyRateLimit.mockImplementation(
      (config: { namespace: string; allowedPerInterval: number }, identifier: string) => {
        const key = `${config.namespace}|${identifier}`;
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        if (count > config.allowedPerInterval) return Promise.reject(new TooManyRequests(60));
        return Promise.resolve({ allowed: true });
      }
    );
  };

  test("100 calls a minute per token answer 429 with Retry-After, before the database is read", async () => {
    limitBy("api:v3:workflow-webhook:token");

    const response = await call();

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        namespace: "api:v3:workflow-webhook:token",
        allowedPerInterval: 100,
        interval: 60,
      }),
      `${WORKFLOW_ID}:${tokenHash(TOKEN).slice(0, 16)}`
    );
    expect(JSON.stringify(mocks.applyRateLimit.mock.calls)).not.toContain(TOKEN);
    expect(mocks.workflowFindUnique).not.toHaveBeenCalled();
  });

  test("100 calls a minute per workflow answer 429 once the token matched", async () => {
    limitBy("api:v3:workflow-webhook");

    const response = await call();

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        namespace: "api:v3:workflow-webhook",
        allowedPerInterval: 100,
        interval: 60,
      }),
      WORKFLOW_ID
    );
    expect(mocks.runCreate).not.toHaveBeenCalled();
  });

  test("a wrong token never spends the workflow's limit, and answers the 404 an unknown id does", async () => {
    limitBy("api:v3:workflow-webhook");

    const response = await call({ token: OTHER_TOKEN });

    expect(response.status).toBe(404);
    expect(mocks.applyRateLimit).not.toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "api:v3:workflow-webhook" }),
      expect.anything()
    );
  });

  test("a flood of wrong tokens to a known id does not lock the real caller out", async () => {
    countCalls();

    // One wrong token repeated (its own bucket runs out), then a new wrong token on every call.
    for (let i = 0; i < 105; i++) {
      expect([404, 429]).toContain((await call({ token: OTHER_TOKEN })).status);
    }
    for (let i = 0; i < 105; i++) {
      expect((await call({ token: `${OTHER_TOKEN}${i}` })).status).toBe(404);
    }

    expect((await call()).status).toBe(202);
  });

  test("a wrong token repeated past the limit gets the 429 an unknown id gets, before the database", async () => {
    countCalls();
    const unknownId = "cm9zr4unknown0008l8abcdefg";
    mocks.workflowFindUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(where.id === WORKFLOW_ID ? webhookWorkflow() : null)
    );
    for (let i = 0; i < 100; i++) {
      await call({ token: OTHER_TOKEN });
      await call({ token: OTHER_TOKEN, workflowId: unknownId });
    }
    mocks.workflowFindUnique.mockClear();

    const wrongToken = await call({ token: OTHER_TOKEN });
    const unknownWorkflow = await call({ token: OTHER_TOKEN, workflowId: unknownId });

    expect(wrongToken.status).toBe(429);
    expect(unknownWorkflow.status).toBe(429);
    expect({ ...(await problem(wrongToken)), instance: undefined }).toEqual({
      ...(await problem(unknownWorkflow)),
      instance: undefined,
    });
    expect(mocks.workflowFindUnique).not.toHaveBeenCalled();
  });

  test("the real caller past 100 calls a minute is refused before the database is read", async () => {
    countCalls();
    for (let i = 0; i < 100; i++) {
      expect((await call()).status).toBe(202);
    }
    mocks.workflowFindUnique.mockClear();

    const response = await call();

    expect(response.status).toBe(429);
    expect(mocks.workflowFindUnique).not.toHaveBeenCalled();
  });

  test("the organization's calls per minute answer 429", async () => {
    limitBy("api:v3:workflow-webhook:organization");

    const response = await call();

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ allowedPerInterval: 300, interval: 60 }),
      ORGANIZATION_ID
    );
    expect(mocks.runCreate).not.toHaveBeenCalled();
  });

  test("the workflow's runs per day answer 429", async () => {
    limitBy("api:v3:workflow-webhook:daily-runs");

    const response = await call();

    expect(response.status).toBe(429);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ allowedPerInterval: 10_000, interval: 86_400, failClosed: true }),
      WORKFLOW_ID
    );
    expect(mocks.runCreate).not.toHaveBeenCalled();
  });

  test("a draft does not spend the daily run cap, since it starts no run", async () => {
    limitBy("api:v3:workflow-webhook:daily-runs");
    mocks.workflowFindUnique.mockResolvedValue(webhookWorkflow({ status: "draft" }));

    expect((await call()).status).toBe(202);
  });
});

describe("403", () => {
  test("when the organization's plan no longer includes workflows", async () => {
    mocks.getIsWorkflowsEnabled.mockResolvedValue(false);

    const response = await call();

    expect(response.status).toBe(403);
    expect(mocks.getIsWorkflowsEnabled).toHaveBeenCalledWith(ORGANIZATION_ID);
    expect(mocks.sampleUpsert).not.toHaveBeenCalled();
  });

  test("for plain HTTP", async () => {
    const response = await call({ headers: { "x-forwarded-proto": "http" } });

    expect(response.status).toBe(403);
    expect(mocks.sampleUpsert).not.toHaveBeenCalled();
  });

  test("not for plain HTTP when the self-hosting switch is on", async () => {
    flags.allowPlainHttp = true;

    expect((await call({ headers: { "x-forwarded-proto": "http" } })).status).toBe(202);
  });

  test("not for plain HTTP to localhost", async () => {
    const response = await POST(
      new NextRequest(`http://localhost:3000/api/v3/workflows/${WORKFLOW_ID}/webhook/${TOKEN}`, {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ workflowId: WORKFLOW_ID, token: TOKEN }) }
    );

    expect(response.status).toBe(202);
  });

  test("reads the first X-Forwarded-Proto hop", async () => {
    expect((await call({ headers: { "x-forwarded-proto": "https, http" } })).status).toBe(202);
  });
});

describe("the token never leaves in a log line, a problem body or a Sentry event", () => {
  const everythingRecorded = async (response: Response) =>
    JSON.stringify({ body: await response.text(), logLines, sentryCalls });

  const leakCases: Array<[string, () => void, string?]> = [
    ["a 404", () => void mocks.workflowFindUnique.mockResolvedValue(null)],
    ["a 400", () => undefined, "{broken"],
    ["a 429", () => void mocks.applyRateLimit.mockRejectedValue(new TooManyRequests(1))],
    [
      "a 500 from the database",
      () => void mocks.workflowFindUnique.mockRejectedValue(new Error(`boom at /webhook/${TOKEN}`)),
    ],
    ["a 500 while saving", () => void mocks.sampleUpsert.mockRejectedValue(new Error("db down"))],
  ];

  test.each(leakCases)("on %s", async (_label, arrange, body) => {
    arrange();

    const response = await call({ body });
    const recorded = await everythingRecorded(response);

    expect(recorded).not.toContain(TOKEN);
  });

  test("a 500 is still reported to Sentry and logged, with the path redacted", async () => {
    mocks.sampleUpsert.mockRejectedValue(new Error("db down"));

    const response = await call();

    expect(response.status).toBe(500);
    expect(sentryCalls.length).toBeGreaterThan(0);
    expect(JSON.stringify(logLines)).toContain(`/api/v3/workflows/${WORKFLOW_ID}/webhook/[redacted]`);
  });
});
