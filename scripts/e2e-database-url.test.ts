import { describe, expect, test } from "vitest";
import { E2E_WORKER_CONNECTION_LIMIT, withE2eWorkerConnectionLimit } from "./e2e-database-url.mjs";

const BASE = "postgresql://postgres:postgres@localhost:5432/formbricks?schema=public";

describe("withE2eWorkerConnectionLimit", () => {
  test("caps the pool each Playwright worker opens", () => {
    const url = new URL(withE2eWorkerConnectionLimit(BASE)!);

    expect(url.searchParams.get("connection_limit")).toBe(String(E2E_WORKER_CONNECTION_LIMIT));
    expect(url.searchParams.get("schema")).toBe("public");
  });

  test("keeps every Playwright worker, both servers and the outbox worker under Postgres' 100 connections", () => {
    // An 8 vCPU runner: the servers and the outbox worker keep Prisma's default of 2 × CPUs + 1 each,
    // and Playwright starts one worker per CPU.
    const cpus = 8;
    const serverPool = 2 * cpus + 1;
    const total = 3 * serverPool + cpus * E2E_WORKER_CONNECTION_LIMIT;

    // Postgres reserves 3 of its 100 connections for superusers.
    expect(total).toBeLessThanOrEqual(97);
  });

  test("keeps a connection_limit the URL already sets", () => {
    expect(withE2eWorkerConnectionLimit(`${BASE}&connection_limit=20`)).toBe(`${BASE}&connection_limit=20`);
  });

  test("adds the query string to a URL without one", () => {
    const url = new URL(withE2eWorkerConnectionLimit("postgresql://localhost:5432/formbricks")!);

    expect(url.searchParams.get("connection_limit")).toBe(String(E2E_WORKER_CONNECTION_LIMIT));
  });

  test("leaves a missing URL missing", () => {
    expect(withE2eWorkerConnectionLimit(undefined)).toBeUndefined();
    expect(withE2eWorkerConnectionLimit("")).toBe("");
  });
});
