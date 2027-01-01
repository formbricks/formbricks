import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { describe, expect, test } from "vitest";
import { registerDatabasePoolMetrics } from "./database-pool-metrics";

const collect = async (stats: { total: number; idle: number; waiting: number; max: number }) => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
  const provider = new MeterProvider({ readers: [reader] });
  registerDatabasePoolMetrics(provider.getMeter("test"), () => stats);

  await reader.forceFlush();
  const points = exporter
    .getMetrics()
    .flatMap((resourceMetrics) => resourceMetrics.scopeMetrics)
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) =>
      metric.dataPoints.map((point) => [metric.descriptor.name, point.attributes, point.value] as const)
    );
  await provider.shutdown();
  return points;
};

describe("registerDatabasePoolMetrics", () => {
  test("reports used and idle connections, waiting requests and the limit", async () => {
    expect(await collect({ total: 9, idle: 2, waiting: 4, max: 10 })).toEqual([
      ["formbricks_db_pool_connections", { state: "used" }, 7],
      ["formbricks_db_pool_connections", { state: "idle" }, 2],
      ["formbricks_db_pool_waiting_requests", {}, 4],
      ["formbricks_db_pool_max_connections", {}, 10],
    ]);
  });

  test("reports zeros before any pool exists", async () => {
    expect(await collect({ total: 0, idle: 0, waiting: 0, max: 0 })).toEqual([
      ["formbricks_db_pool_connections", { state: "used" }, 0],
      ["formbricks_db_pool_connections", { state: "idle" }, 0],
      ["formbricks_db_pool_waiting_requests", {}, 0],
      ["formbricks_db_pool_max_connections", {}, 0],
    ]);
  });
});
