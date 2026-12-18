import { afterEach, describe, expect, test, vi } from "vitest";
import {
  E2E_POSTGRES_MAX_CONNECTIONS,
  PLAYWRIGHT_WORKER_APPLICATION_NAME,
  PLAYWRIGHT_WORKER_CONNECTION_LIMIT,
  PLAYWRIGHT_WORKER_POOL_TIMEOUT_SECONDS,
  e2eConnectionPeak,
  withE2eServerPool,
  withPlaywrightWorkerPool,
} from "./e2e-database-pool";

const DEV_DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/formbricks?schema=public";

const paramsOf = (url: string | undefined) => new URL(url ?? "").searchParams;

describe("withPlaywrightWorkerPool", () => {
  test("caps the pool of a URL that sets no connection_limit and keeps its other parameters", () => {
    const params = paramsOf(withPlaywrightWorkerPool(DEV_DATABASE_URL));

    expect(params.get("connection_limit")).toBe(String(PLAYWRIGHT_WORKER_CONNECTION_LIMIT));
    expect(params.get("schema")).toBe("public");
  });

  test("lowers a larger connection_limit and keeps a smaller one", () => {
    expect(
      paramsOf(withPlaywrightWorkerPool(`${DEV_DATABASE_URL}&connection_limit=20`)).get("connection_limit")
    ).toBe(String(PLAYWRIGHT_WORKER_CONNECTION_LIMIT));
    expect(
      paramsOf(withPlaywrightWorkerPool(`${DEV_DATABASE_URL}&connection_limit=1`)).get("connection_limit")
    ).toBe("1");
  });

  test("names the connections so pg_stat_activity tells the test workers apart, unless a name is set", () => {
    expect(paramsOf(withPlaywrightWorkerPool(DEV_DATABASE_URL)).get("application_name")).toBe(
      PLAYWRIGHT_WORKER_APPLICATION_NAME
    );
    expect(
      paramsOf(withPlaywrightWorkerPool(`${DEV_DATABASE_URL}&application_name=mine`)).get("application_name")
    ).toBe("mine");
  });

  test("lets a seeding burst wait longer for a pooled connection, unless the URL sets its own wait", () => {
    expect(paramsOf(withPlaywrightWorkerPool(DEV_DATABASE_URL)).get("pool_timeout")).toBe(
      String(PLAYWRIGHT_WORKER_POOL_TIMEOUT_SECONDS)
    );
    expect(
      paramsOf(withPlaywrightWorkerPool(`${DEV_DATABASE_URL}&pool_timeout=10`)).get("pool_timeout")
    ).toBe("10");
  });

  test("is idempotent, because each worker process loads the config again", () => {
    const once = withPlaywrightWorkerPool(DEV_DATABASE_URL);
    expect(withPlaywrightWorkerPool(once)).toBe(once);
  });

  test("leaves a missing or unparseable URL for @formbricks/database to report", () => {
    expect(withPlaywrightWorkerPool(undefined)).toBeUndefined();
    expect(withPlaywrightWorkerPool("")).toBe("");
    expect(withPlaywrightWorkerPool("not a url")).toBe("not a url");
  });
});

describe("the E2E job's PostgreSQL connection budget", () => {
  test("caps all three apps and the outbox worker and releases idle clients between projects", () => {
    const server = withE2eServerPool(DEV_DATABASE_URL);
    expect(paramsOf(server).get("connection_limit")).toBe("8");
    expect(paramsOf(server).get("max_idle_connection_lifetime")).toBe("5");
    expect(paramsOf(server).get("schema")).toBe("public");
    const worker = paramsOf(withPlaywrightWorkerPool(server));
    expect(worker.get("connection_limit")).toBe(String(PLAYWRIGHT_WORKER_CONNECTION_LIMIT));
    expect(worker.get("max_idle_connection_lifetime")).toBe("5");
    expect(e2eConnectionPeak(8)).toBe(4 * 8 + 8 * PLAYWRIGHT_WORKER_CONNECTION_LIMIT);
  });

  // e2e.yml runs on an 8 vCPU runner by default and on GitHub's 4 vCPU one for forks, with one Playwright
  // worker per CPU. A worker being replaced after a failure can briefly overlap its successor, so the
  // budget keeps one worker's pool spare.
  test.each([4, 8])("fits under max_connections with %i CPUs and one worker per CPU", (cpus) => {
    expect(e2eConnectionPeak(cpus)).toBeLessThanOrEqual(
      E2E_POSTGRES_MAX_CONNECTIONS - PLAYWRIGHT_WORKER_CONNECTION_LIMIT
    );
  });
});

describe("playwright.config.ts", () => {
  const originalUrl = process.env.DATABASE_URL;

  afterEach(() => {
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
    vi.resetModules();
  });

  // The runner and every worker load the config before any spec imports @formbricks/database, whose
  // client reads DATABASE_URL once, at import.
  test("caps the pool every Playwright worker's Prisma client opens", async () => {
    process.env.DATABASE_URL = DEV_DATABASE_URL;

    await import("../playwright.config");

    expect(paramsOf(process.env.DATABASE_URL).get("connection_limit")).toBe(
      String(PLAYWRIGHT_WORKER_CONNECTION_LIMIT)
    );
  });
});
