import { describe, expect, test, vi } from "vitest";
import {
  BUNDLED_INSTRUMENTATION_NAMES,
  createNodeInstrumentations,
  getMetricExportIntervalMs,
  httpInstrumentationConfig,
  pinoInstrumentationConfig,
  selectNodeInstrumentations,
} from "./instrumentation-node-config";

describe("instrumentation config", () => {
  test("leaves Pino log export to the OTEL_LOGS_ENABLED transport", () => {
    expect(pinoInstrumentationConfig).toMatchObject({
      disableLogSending: true,
    });
  });

  test.each([
    "/health",
    "/health?probe=1",
    "/metrics",
    "/metrics?format=prometheus",
    "/metrics/runtime",
    "/api/v2/health",
    "/api/v2/health?probe=1",
  ])("ignores the %s endpoint", (url) => {
    expect(httpInstrumentationConfig.ignoreIncomingRequestHook?.({ url } as never)).toBe(true);
  });

  test.each(["/auth/login", "/metrics-dashboard"])("instruments the %s route", (url) => {
    expect(httpInstrumentationConfig.ignoreIncomingRequestHook?.({ url } as never)).toBe(false);
  });
});

describe("selectNodeInstrumentations", () => {
  const ALL = ["http", "undici", "ioredis", "redis", "pino", "runtime-node", "grpc", "aws-sdk"];

  test("turns every bundled instrumentation on by default", () => {
    const warn = vi.fn();
    expect(selectNodeInstrumentations({}, warn)).toEqual(ALL);
    expect(BUNDLED_INSTRUMENTATION_NAMES).toEqual(ALL);
    expect(warn).not.toHaveBeenCalled();
  });

  test("treats empty settings as unset, as upstream does", () => {
    expect(
      selectNodeInstrumentations(
        { OTEL_NODE_ENABLED_INSTRUMENTATIONS: "", OTEL_NODE_DISABLED_INSTRUMENTATIONS: "" },
        vi.fn()
      )
    ).toEqual(ALL);
  });

  test("keeps only the enabled list, and runtime-node, which is always on", () => {
    expect(
      selectNodeInstrumentations({ OTEL_NODE_ENABLED_INSTRUMENTATIONS: "http, undici" }, vi.fn())
    ).toEqual(["http", "undici", "runtime-node"]);
  });

  test("drops disabled names, which win over the enabled list", () => {
    expect(
      selectNodeInstrumentations(
        {
          OTEL_NODE_ENABLED_INSTRUMENTATIONS: "http,undici,redis",
          OTEL_NODE_DISABLED_INSTRUMENTATIONS: "undici,runtime-node",
        },
        vi.fn()
      )
    ).toEqual(["http", "redis", "runtime-node"]);
    expect(
      selectNodeInstrumentations({ OTEL_NODE_DISABLED_INSTRUMENTATIONS: "grpc,aws-sdk" }, vi.fn())
    ).toEqual(["http", "undici", "ioredis", "redis", "pino", "runtime-node"]);
  });

  test("warns about names Formbricks does not bundle and ignores them", () => {
    const warn = vi.fn<(message: string) => void>();
    expect(
      selectNodeInstrumentations(
        { OTEL_NODE_ENABLED_INSTRUMENTATIONS: "http,express", OTEL_NODE_DISABLED_INSTRUMENTATIONS: "fs" },
        warn
      )
    ).toEqual(["http", "runtime-node"]);
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      "OTEL_NODE_ENABLED_INSTRUMENTATIONS names express, which Formbricks does not bundle; ignored. Bundled: http, undici, ioredis, redis, pino, runtime-node, grpc, aws-sdk.",
      "OTEL_NODE_DISABLED_INSTRUMENTATIONS names fs, which Formbricks does not bundle; ignored. Bundled: http, undici, ioredis, redis, pino, runtime-node, grpc, aws-sdk.",
    ]);
  });

  test("treats inherited object keys as names it does not bundle", () => {
    const warn = vi.fn<(message: string) => void>();
    expect(
      selectNodeInstrumentations({ OTEL_NODE_ENABLED_INSTRUMENTATIONS: "toString,constructor" }, warn)
    ).toEqual(["runtime-node"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("names toString, constructor, which"));
  });

  test("ignores empty items, such as a trailing comma", () => {
    const warn = vi.fn();
    expect(selectNodeInstrumentations({ OTEL_NODE_ENABLED_INSTRUMENTATIONS: "http," }, warn)).toEqual([
      "http",
      "runtime-node",
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  test("skips an instrumentation whose constructor throws and reports it", async () => {
    const http = await import("@opentelemetry/instrumentation-http");
    const failure = new Error("boom");
    const spy = vi.spyOn(http, "HttpInstrumentation").mockImplementationOnce(function throwing() {
      throw failure;
    });
    const onError = vi.fn();
    const names = createNodeInstrumentations(["http", "pino"], onError).map((i) => i.instrumentationName);
    expect(names).toEqual(["@opentelemetry/instrumentation-pino"]);
    expect(onError).toHaveBeenCalledWith("http", failure);
    spy.mockRestore();
  });

  test("creates one instrumentation per selected name", () => {
    const names = createNodeInstrumentations(["http", "pino"], vi.fn()).map((i) => i.instrumentationName);
    expect(names).toEqual(["@opentelemetry/instrumentation-http", "@opentelemetry/instrumentation-pino"]);
  });
});

describe("getMetricExportIntervalMs", () => {
  test("honours a positive integer interval", () => {
    expect(getMetricExportIntervalMs("15000")).toBe(15_000);
  });

  test("honours the longest interval Node's timers allow", () => {
    expect(getMetricExportIntervalMs("2147483647")).toBe(2_147_483_647);
  });

  test.each([undefined, "", "0", "-5", "15s", "1.5", "2147483648", "2592000000"])(
    "falls back to 60 s for %j",
    (value) => {
      expect(getMetricExportIntervalMs(value)).toBe(60_000);
    }
  );
});
