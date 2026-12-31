import { Pool } from "pg";
import { describe, expect, test } from "vitest";
import { createPrismaPgAdapter, getPostgresPoolStats } from "./prisma-adapter";

describe("createPrismaPgAdapter pool ownership", () => {
  test("passes a pg Pool instance recognized by PrismaPg", async () => {
    const { adapter, connectionString } = createPrismaPgAdapter(
      "postgresql://app:secret@database:5432/formbricks?connect_timeout=15"
    );

    const connection = await adapter.connect();

    try {
      const pool = connection.underlyingDriver();

      expect(pool).toBeInstanceOf(Pool);
      expect(pool.options.connectionString).toBe(connectionString);
    } finally {
      await connection.dispose();
    }
  });
});

describe("getPostgresPoolStats", () => {
  test("counts a pool from the moment it is created until it is closed", async () => {
    const before = getPostgresPoolStats();
    const { adapter } = createPrismaPgAdapter(
      "postgresql://app:secret@database:5432/formbricks?connection_limit=7"
    );
    const connection = await adapter.connect();

    expect(getPostgresPoolStats()).toEqual({ ...before, max: before.max + 7 });

    // Prisma owns the pool it was given and ends it when the adapter is disposed.
    await connection.dispose();

    expect(getPostgresPoolStats()).toEqual(before);
  });
});
