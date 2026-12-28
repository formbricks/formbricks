import { readFileSync } from "node:fs";
import type Pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LOG_LEVELS } from "./types/logger";

const { mockStreamSym, mockPino } = vi.hoisted(() => ({
  mockStreamSym: Symbol("pino.stream"),
  mockPino: vi.fn<(options: Pino.LoggerOptions) => ReturnType<typeof createMockLogger>>(),
}));

const originalNodeEnv = process.env.NODE_ENV;
const originalLogLevel = process.env.LOG_LEVEL;
const originalNextRuntime = process.env.NEXT_RUNTIME;
const originalOtelEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
const originalOtelLogsEnabled = process.env.OTEL_LOGS_ENABLED;
const originalOtelServiceName = process.env.OTEL_SERVICE_NAME;
const originalNpmPackageVersion = process.env.npm_package_version;
const originalEnvironment = process.env.ENVIRONMENT;
const processHandlersAttachedKey = Symbol.for("@formbricks/logger/process-handlers-attached");

const restoreEnv = (key: string, value: string | undefined): void => {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, key);
    return;
  }

  process.env[key] = value;
};

function createMockLogger() {
  return {
    debug: vi.fn<Pino.LogFn>(),
    info: vi.fn<Pino.LogFn>(),
    audit: vi.fn<Pino.LogFn>(),
    warn: vi.fn<Pino.LogFn>(),
    error: vi.fn<Pino.LogFn>(),
    fatal: vi.fn<Pino.LogFn>(),
    child: vi.fn<Pino.Logger["child"]>().mockReturnThis(),
    flush: vi.fn<Pino.Logger["flush"]>(),
  };
}

vi.mock("pino", () => ({
  default: mockPino,
  symbols: { streamSym: mockStreamSym },
  stdSerializers: {
    err: vi.fn<typeof Pino.stdSerializers.err>(),
    req: vi.fn<typeof Pino.stdSerializers.req>(),
    res: vi.fn<typeof Pino.stdSerializers.res>(),
  },
}));

describe("Logger", () => {
  beforeEach(() => {
    // Clear module cache to reset logger for each test
    vi.resetModules();

    // Reset mocks
    vi.clearAllMocks();
    mockPino.mockImplementation(createMockLogger);

    // Set default environment for tests
    process.env.NODE_ENV = "development";
    process.env.LOG_LEVEL = "info";
    delete process.env.NEXT_RUNTIME;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.OTEL_LOGS_ENABLED;
    delete process.env.OTEL_SERVICE_NAME;
    delete process.env.npm_package_version;
    delete process.env.ENVIRONMENT;
    Reflect.deleteProperty(process, processHandlersAttachedKey);
  });

  afterEach(() => {
    restoreEnv("NODE_ENV", originalNodeEnv);
    restoreEnv("LOG_LEVEL", originalLogLevel);
    restoreEnv("NEXT_RUNTIME", originalNextRuntime);
    restoreEnv("OTEL_EXPORTER_OTLP_ENDPOINT", originalOtelEndpoint);
    restoreEnv("OTEL_LOGS_ENABLED", originalOtelLogsEnabled);
    restoreEnv("OTEL_SERVICE_NAME", originalOtelServiceName);
    restoreEnv("npm_package_version", originalNpmPackageVersion);
    restoreEnv("ENVIRONMENT", originalEnvironment);
    Reflect.deleteProperty(process, processHandlersAttachedKey);
  });

  test("logger is created with development config when NODE_ENV is not production", async () => {
    process.env.NODE_ENV = "development";
    const { logger } = await import("./logger");

    expect(mockPino).toHaveBeenCalledWith(
      expect.objectContaining({
        transport: expect.objectContaining({
          target: "pino-pretty",
        }) as Pino.TransportSingleOptions,
      })
    );

    expect(logger).toBeDefined();
  });

  test("logger is created with production config when NODE_ENV is production", async () => {
    process.env.NODE_ENV = "production";
    const { logger } = await import("./logger");

    expect(mockPino).toHaveBeenCalledWith(
      expect.not.objectContaining({
        transport: expect.any(Object) as Pino.TransportSingleOptions,
      })
    );

    expect(logger).toBeDefined();
  });

  test("production OTEL endpoint does not enable OTEL log transport without OTEL_LOGS_ENABLED", async () => {
    process.env.NODE_ENV = "production";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://signoz-otel-collector.signoz:4318";

    const { logger } = await import("./logger");

    expect(mockPino).toHaveBeenCalledWith(
      expect.not.objectContaining({
        transport: expect.any(Object) as Pino.TransportSingleOptions,
      })
    );

    expect(logger).toBeDefined();
  });

  test("production OTEL logs use the runtime-root pino-opentelemetry transport target when enabled", async () => {
    process.env.NODE_ENV = "production";
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://signoz-otel-collector.signoz:4318";
    process.env.OTEL_LOGS_ENABLED = "1";
    process.env.OTEL_SERVICE_NAME = "formbricks-web";
    process.env.npm_package_version = "5.1.2";
    const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue("/home/nextjs/apps/web");

    const { logger } = await import("./logger");
    const loggerConfig = mockPino.mock.calls[0][0];
    cwdSpy.mockRestore();

    expect(loggerConfig.transport).toEqual(
      expect.objectContaining({
        targets: expect.arrayContaining([
          expect.objectContaining({
            target:
              "/home/nextjs/node_modules/pino-opentelemetry-transport/lib/pino-opentelemetry-transport.js",
            options: expect.objectContaining({
              loggerName: "formbricks-web",
              serviceVersion: "5.1.2",
              resourceAttributes: expect.objectContaining({
                "service.name": "formbricks-web",
                "service.version": "5.1.2",
              }) as Record<string, string>,
            }) as Record<string, unknown>,
          }),
        ]) as Pino.TransportTargetOptions[],
      })
    );

    expect(logger).toBeDefined();
  });

  test("edge runtime never configures Pino worker transports even when OTEL logs are enabled", async () => {
    process.env.NODE_ENV = "development";
    process.env.NEXT_RUNTIME = "edge";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://signoz-otel-collector.signoz:4318";
    process.env.OTEL_LOGS_ENABLED = "1";

    const { logger } = await import("./logger");
    const loggerConfig = mockPino.mock.calls[0][0];

    expect(loggerConfig.transport).toBeUndefined();
    expect(logger).toBeDefined();
  });

  test("getLogLevel defaults to 'info' in development mode", async () => {
    process.env.NODE_ENV = "development";
    process.env.LOG_LEVEL = undefined;

    const { logger: _logger } = await import("./logger");

    expect(mockPino).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "info",
      })
    );
  });

  test("getLogLevel defaults to 'warn' in production mode", async () => {
    process.env.NODE_ENV = "production";
    process.env.LOG_LEVEL = undefined;

    const { logger: _logger } = await import("./logger");

    expect(mockPino).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
      })
    );
  });

  test("getLogLevel respects LOG_LEVEL env variable when valid", async () => {
    process.env.LOG_LEVEL = "debug";

    const { logger: _logger } = await import("./logger");

    expect(mockPino).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "debug",
      })
    );
  });

  test("withContext creates a child logger with provided context", async () => {
    // Clear cache to get a fresh instance
    vi.resetModules();

    const mockLogger = createMockLogger();
    mockPino.mockReturnValue(mockLogger);

    // Now import the logger with our updated mock
    const { logger } = await import("./logger");

    const context = { requestId: "123", userId: "456" };
    logger.withContext(context);

    // Check that the child method was called with the context
    expect(mockLogger.child).toHaveBeenCalledWith(context);
  });

  test("request creates a child logger with HTTP request info", async () => {
    // Clear cache to get a fresh instance
    vi.resetModules();

    const mockLogger = createMockLogger();
    mockPino.mockReturnValue(mockLogger);

    // Now import the logger with our updated mock
    const { logger } = await import("./logger");

    const req = {
      method: "GET",
      url: "https://example.com/test",
    };

    logger.request(req as unknown as Request);

    // Check that the child method was called with the expected object
    expect(mockLogger.child).toHaveBeenCalledWith({
      method: "GET",
      url: "https://example.com/test",
    });
  });

  test("logger has all expected log level methods", async () => {
    const { logger } = await import("./logger");

    LOG_LEVELS.forEach((level) => {
      expect(typeof logger[level]).toBe("function");
    });
  });

  test("transport errors are written to stderr without recursively logging", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    const transportError = new Error("transport failed");
    const stream = {
      on: vi.fn<(event: "error", listener: (error: unknown) => void) => void>((_event, listener) => {
        listener(transportError);
      }),
    };
    const mockLogger = { ...createMockLogger(), [mockStreamSym]: stream };
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    mockPino.mockReturnValue(mockLogger);

    await import("./logger");

    expect(stream.on).toHaveBeenCalledWith("error", expect.any(Function));
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining('[logger] Pino transport error: {"errName":"Error"')
    );
    expect(stderrSpy).not.toHaveBeenCalledWith(expect.stringContaining("transport failed"));
    expect(mockLogger.error).not.toHaveBeenCalled();

    stderrSpy.mockRestore();
  });

  test("process handlers are attached in Node.js environment", async () => {
    const processSpy = vi.spyOn(process, "on");
    processSpy.mockImplementation(() => process); // Return process for chaining

    process.env.NEXT_RUNTIME = "nodejs";

    mockPino.mockReturnValue(createMockLogger());

    await import("./logger");

    // Check that process handlers were attached
    expect(processSpy).toHaveBeenCalledWith("uncaughtException", expect.any(Function));
    expect(processSpy).toHaveBeenCalledWith("unhandledRejection", expect.any(Function));
    expect(processSpy).toHaveBeenCalledWith("SIGTERM", expect.any(Function));
    expect(processSpy).toHaveBeenCalledWith("SIGINT", expect.any(Function));

    processSpy.mockRestore();
  });

  test("logs an unhandled rejection without exposing its message during shutdown", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    const processSpy = vi.spyOn(process, "on").mockImplementation(() => process);
    try {
      await import("./logger");
      const onRejection = processSpy.mock.calls.find(([event]) => event === "unhandledRejection")?.[1];
      onRejection?.(new Error("private rejection detail"));

      const mockLogger = mockPino.mock.results.find((result) => result.type === "return")?.value;
      expect(mockLogger?.error).toHaveBeenCalledWith(
        { errName: "Error", errStack: expect.not.stringContaining("private rejection detail") as string },
        "Error during shutdown (unhandledRejection)"
      );
    } finally {
      processSpy.mockRestore();
    }
  });

  test("process handlers are attached only once across bundled logger instances", async () => {
    const processSpy = vi.spyOn(process, "on");
    processSpy.mockImplementation(() => process);
    process.env.NEXT_RUNTIME = "nodejs";

    await import("./logger");
    vi.resetModules();
    await import("./logger");

    expect(processSpy).toHaveBeenCalledTimes(4);

    processSpy.mockRestore();
  });

  test("removes partially attached process handlers before retrying registration", async () => {
    const registrationError = new Error("registration failed");
    let registrationCount = 0;
    const processOnSpy = vi.spyOn(process, "on");
    const processOffSpy = vi.spyOn(process, "off");
    processOnSpy.mockImplementation(() => {
      registrationCount += 1;
      if (registrationCount === 3) throw registrationError;
      return process;
    });
    processOffSpy.mockImplementation(() => process);
    process.env.NEXT_RUNTIME = "nodejs";

    await import("./logger");
    const mockLogger = mockPino.mock.results.find((result) => result.type === "return")?.value;
    expect(mockLogger?.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.not.stringContaining("registration failed") as string },
      "Error attaching process event handlers"
    );
    expect(processOffSpy).toHaveBeenCalledTimes(2);
    expect(processOffSpy).toHaveBeenCalledWith("unhandledRejection", expect.any(Function));
    expect(processOffSpy).toHaveBeenCalledWith("uncaughtException", expect.any(Function));
    expect(
      (process as typeof process & { [key: symbol]: boolean | undefined })[processHandlersAttachedKey]
    ).toBe(undefined);

    processOnSpy.mockClear();
    processOnSpy.mockImplementation(() => process);
    processOffSpy.mockClear();
    vi.resetModules();

    await import("./logger");

    expect(processOnSpy).toHaveBeenCalledTimes(4);
    expect(processOffSpy).not.toHaveBeenCalled();

    processOnSpy.mockRestore();
    processOffSpy.mockRestore();
  });

  test("process handlers are not attached outside Node.js environment", async () => {
    const processSpy = vi.spyOn(process, "on");
    processSpy.mockImplementation(() => process); // Return process for chaining

    process.env.NEXT_RUNTIME = "edge";

    mockPino.mockReturnValue(createMockLogger());

    await import("./logger");

    // No handlers should be attached for particular events
    expect(processSpy).not.toHaveBeenCalledWith("uncaughtException", expect.any(Function));
    expect(processSpy).not.toHaveBeenCalledWith("unhandledRejection", expect.any(Function));
    expect(processSpy).not.toHaveBeenCalledWith("SIGTERM", expect.any(Function));
    expect(processSpy).not.toHaveBeenCalledWith("SIGINT", expect.any(Function));

    processSpy.mockRestore();
  });

  /**
   * ENG-2602: `apps/web/proxy.ts` runs in the Edge Runtime and imports this module, and Next.js's
   * Edge bundler scans statically — a literal `process.on(` in the source text warns regardless of
   * the `NEXT_RUNTIME !== "nodejs"` guard it sits behind. Resolving the handle through
   * `getNodeProcess()` is what keeps the reference invisible to that scan, so the source text is
   * the thing under test here; the behavioural tests above cover that the calls still land.
   */
  test("no statically-analysable process.on/process.off reference survives in the module source", () => {
    const source = readFileSync(new URL("./logger.ts", import.meta.url), "utf8");

    expect(source).not.toMatch(/\bprocess\.(on|off)\(/);
  });
});
