import type { Meter } from "@opentelemetry/api";
import type { TPostgresPoolStats } from "@formbricks/database/prisma-adapter";

/**
 * PostgreSQL pool gauges for this process: how many connections are open, in use and idle, how many
 * requests wait for one, and the limit. With the backend in its own process each process has its own
 * pool, so these are read per process (ADR 0130): a pool that sits at its limit with requests
 * waiting is the signal that its share of the connections is too small.
 *
 * Names carry their unit, like the jobs metrics. No attribute carries a tenant or a query.
 */
export const registerDatabasePoolMetrics = (
  meter: Meter,
  readStats: () => TPostgresPoolStats | Promise<TPostgresPoolStats>
): void => {
  const connections = meter.createObservableGauge("formbricks_db_pool_connections", {
    description: "Open PostgreSQL connections in this process's pool, by state (used or idle)",
    unit: "{connection}",
  });
  const waiting = meter.createObservableGauge("formbricks_db_pool_waiting_requests", {
    description: "Requests waiting for a PostgreSQL connection because the pool is at its limit",
    unit: "{request}",
  });
  const limit = meter.createObservableGauge("formbricks_db_pool_max_connections", {
    description: "The most PostgreSQL connections this process's pool may open",
    unit: "{connection}",
  });

  meter.addBatchObservableCallback(
    async (result) => {
      const stats = await readStats();
      result.observe(connections, stats.total - stats.idle, { state: "used" });
      result.observe(connections, stats.idle, { state: "idle" });
      result.observe(waiting, stats.waiting);
      result.observe(limit, stats.max);
    },
    [connections, waiting, limit]
  );
};
