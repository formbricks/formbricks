import { readFileSync } from "node:fs";
// Import pino after the mock is defined
import Pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LOG_LEVELS } from "./types/logger";

// Store original environment variables outside any function
const { mockStreamSym } = vi.hoisted(() => ({ mockStreamSym: Symbol("pino.stream") }));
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

function createMockLogger(): Pino.Logger {
  return {
    debug: vi.fn().mockReturnThis(),
    info: vi.fn().mockReturnThis(),
    audit: vi.fn().mockReturnThis(),
    warn: vi.fn().mockReturnThis(),
    error: vi.fn().mockReturnThis(),
    fatal: vi.fn().mockReturnThis(),
    child: vi.fn().mockReturnThis(),
    flush: vi.fn(),
    level: "info",
    trace: vi.fn().mockReturnThis(),
    silent: vi.fn().mockReturnThis(),
    // LoggerExtras
    version: "1.0.0",
    levels: {
      values: {},
      labels: {},
    },
    useLevelLabels: false,
    levelVal: 30,
    setLevel: vi.fn(),
    setBindings: vi.fn(),
    getBindings: vi.fn(),
    isLevelEnabled: vi.fn().mockReturnValue(true),
    pino: vi.fn(),
    // EventEmitter methods
    onChild: vi.fn(),
    on: vi.fn(),
    addListener: vi.fn(),
    once: vi.fn(),
    off: vi.fn(),
    removeListener: vi.fn(),
    removeAllListeners: vi.fn(),
    emit: vi.fn(),
    listenerCount: vi.fn(),
    prependListener: vi.fn(),
    prependOnceListener: vi.fn(),
    eventNames: vi.fn(),
    listeners: vi.fn(),
    rawListeners: vi.fn(),
    // Remaining required properties
    bindings: () => ({ level: "info", severity: "info" }),
    setMaxListeners: vi.fn(),
    getMaxListeners: vi.fn(),
    // Custom levels for logger
    customLevels: { audit: 35 },
    useOnlyCustomLevels: true,
  } as unknown as Pino.Logger;
}

// Define the mock before any imports that use it
// Move mock outside of any function to avoid hoisting issues
vi.mock("pino", () => {
  return {
    default: vi.fn(() => createMockLogger()),
    symbols: {
      streamSym: mockStreamSym,
    },
    stdSerializers: {
      err: vi.fn(),
      req: vi.fn(),
      res: vi.fn(),
    },
  };
});

describe("Logger", () => {
  beforeEach(() => {
    // Clear module cache to reset logger for each test
    vi.resetModules();

    // Reset mocks
    vi.clearAllMocks();
    vi.mocked(Pino).mockImplementation(() => createMockLogger() as unknown as ReturnType<typeof Pino>);
    (Pino as unknown as { symbols: { streamSym: symbol } }).symbols = { streamSym: mockStreamSym };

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

    expect(Pino).toHaveBeenCalledWith(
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

    expect(Pino).toHaveBeenCalledWith(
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

    expect(Pino).toHaveBeenCalledWith(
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
    const loggerConfig = vi.mocked(Pino).mock.calls.at(-1)?.[0] as Pino.LoggerOptions;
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
    const loggerConfig = vi.mocked(Pino).mock.calls.at(-1)?.[0] as Pino.LoggerOptions;

    expect(loggerConfig.transport).toBeUndefined();
    expect(logger).toBeDefined();
  });

  test("getLogLevel defaults to 'info' in development mode", async () => {
    process.env.NODE_ENV = "development";
    process.env.LOG_LEVEL = undefined;

    const { logger: _logger } = await import("./logger");

    expect(Pino).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "info",
      })
    );
  });

  test("getLogLevel defaults to 'warn' in production mode", async () => {
    process.env.NODE_ENV = "production";
    process.env.LOG_LEVEL = undefined;

    const { logger: _logger } = await import("./logger");

    expect(Pino).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
      })
    );
  });

  test("getLogLevel respects LOG_LEVEL env variable when valid", async () => {
    process.env.LOG_LEVEL = "debug";

    const { logger: _logger } = await import("./logger");

    expect(Pino).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "debug",
      })
    );
  });

  test("withContext creates a child logger with provided context", async () => {
    // Clear cache to get a fresh instance
    vi.resetModules();

    // Create a child spy before importing the logger
    const childSpy = vi.fn().mockReturnThis();

    const mockLogger = createMockLogger();
    mockLogger.child = childSpy;
    vi.mocked(Pino).mockReturnValue(mockLogger as unknown as ReturnType<typeof Pino>);

    // Now import the logger with our updated mock
    const { logger } = await import("./logger");

    const context = { requestId: "123", userId: "456" };
    logger.withContext(context);

    // Check that the child method was called with the context
    expect(childSpy).toHaveBeenCalledWith(context);
  });

  test("request creates a child logger with HTTP request info", async () => {
    // Clear cache to get a fresh instance
    vi.resetModules();

    // Create a child spy before importing the logger
    const childSpy = vi.fn().mockReturnThis();

    const mockLogger = createMockLogger();
    mockLogger.child = childSpy;
    vi.mocked(Pino).mockReturnValue(mockLogger as unknown as ReturnType<typeof Pino>);

    // Now import the logger with our updated mock
    const { logger } = await import("./logger");

    const req = {
      method: "GET",
      url: "https://example.com/test",
    };

    logger.request(req as unknown as Request);

    // Check that the child method was called with the expected object
    expect(childSpy).toHaveBeenCalledWith({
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
      on: vi.fn((_event: "error", listener: (error: unknown) => void) => {
        listener(transportError);
      }),
    };
    const mockLogger = createMockLogger();
    (mockLogger as unknown as { [mockStreamSym]: typeof stream })[mockStreamSym] = stream;
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    vi.mocked(Pino).mockReturnValue(mockLogger as unknown as ReturnType<typeof Pino>);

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

    vi.mocked(Pino).mockReturnValue(createMockLogger() as unknown as ReturnType<typeof Pino>);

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

      const mockLogger = vi.mocked(Pino).mock.results.find((result) => result.type === "return")?.value;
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
    const mockLogger = vi.mocked(Pino).mock.results.find((result) => result.type === "return")?.value;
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

    vi.mocked(Pino).mockReturnValue(createMockLogger() as unknown as ReturnType<typeof Pino>);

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
