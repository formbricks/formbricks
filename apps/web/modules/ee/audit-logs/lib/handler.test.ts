import { headers } from "next/headers";
import { after } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { getClientIpFromHeaders } from "@/lib/utils/client-ip";
import { getIsAuditLogsEnabled } from "@/modules/ee/license-check/lib/utils";
import { TActor, TAuditAction, TAuditStatus, TAuditTarget, ZAuditLogEventSchema } from "../types/audit-log";
// Import original module to access its original exports for the mock factory
import * as OriginalHandler from "./handler";

// Use 'var' for all mock handles used in vi.mock factories to avoid hoisting/TDZ issues
// eslint-disable-next-line no-var -- assigned by the hoisted vi.mock factories, which run before a `let` is initialised
var serviceLogAuditEventMockHandle: ReturnType<typeof vi.fn>; // NOSONAR / test code
// eslint-disable-next-line no-var -- assigned by the hoisted vi.mock factories, which run before a `let` is initialised
var loggerErrorMockHandle: ReturnType<typeof vi.fn>; // NOSONAR / test code

// The env var, the licence and Cloud are combined by getIsAuditLogsEnabled (tested in
// license-check/lib/utils.limits-and-feature-access.test.ts). Here it is the only switch, so every entry point is held to it.
const { auditGate } = vi.hoisted(() => ({ auditGate: { enabled: true } }));

// next/server's after() runs its callback once the response is sent; collect them so a test can flush.
const { afterCallbacks } = vi.hoisted(() => ({ afterCallbacks: [] as Promise<unknown>[] }));

vi.mock("@/app/lib/api/with-api-logging", () => ({ buildAuditLogBaseObject: vi.fn() }));

vi.mock("next/server", () => ({
  after: vi.fn((callback: () => Promise<unknown>) => {
    afterCallbacks.push(Promise.resolve().then(callback));
  }),
}));

const flushAfter = async () => {
  await Promise.all(afterCallbacks.splice(0));
};

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsAuditLogsEnabled: vi.fn(() => Promise.resolve(auditGate.enabled)),
}));

vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return {
    ...actual,
    // Set, so a disabled gate is the only reason an event is skipped
    AUDIT_LOG_ENABLED: true,
    AUDIT_LOG_GET_USER_IP: true,
  };
});
vi.mock("next/headers", () => ({
  headers: vi.fn().mockResolvedValue(new Headers({ "user-agent": "audit-test-agent" })),
}));

vi.mock("@/lib/utils/client-ip", () => ({
  getClientIpFromHeaders: vi.fn().mockResolvedValue("127.0.0.1"),
  UNTRUSTED_CLIENT_IP: "untrusted-client-ip",
}));

vi.mock("@/modules/ee/audit-logs/lib/service", () => {
  const mock = vi.fn();
  serviceLogAuditEventMockHandle = mock;
  return { logAuditEvent: mock };
});

vi.mock("./utils", async () => {
  const actualUtils = await vi.importActual("./utils");
  return {
    ...(actualUtils as object),
    redactPII: vi.fn(<T>(obj: T) => obj), // Keep others as simple mocks or actuals if needed
    deepDiff: vi.fn((_a: unknown, _b: unknown) => ({ diff: true })),
  };
});

// Special handling for @formbricks/logger due to hoisting issues
vi.mock("@formbricks/logger", () => {
  const localLoggerErrorMock = vi.fn();
  loggerErrorMockHandle = localLoggerErrorMock;
  return {
    logger: {
      error: localLoggerErrorMock,
      // Ensure other logger methods are available if needed, or mock them as vi.fn()
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      fatal: vi.fn(),
      withContext: vi.fn(() => ({
        // basic stub for withContext
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: localLoggerErrorMock,
        fatal: vi.fn(),
      })),
      request: vi.fn(() => ({
        // basic stub for request
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: localLoggerErrorMock,
        fatal: vi.fn(),
      })),
    },
  };
});

const baseEventParams = {
  action: "created" as TAuditAction,
  targetType: "survey" as TAuditTarget,
  userId: "u1",
  userType: "user" as TActor,
  targetId: "t1",
  organizationId: "org1",
  ipAddress: "127.0.0.1",
  status: "success" as TAuditStatus,
  oldObject: { foo: "bar" },
  newObject: { foo: "baz" },
  // Absolute: the schema validates apiUrl with z.url(). This file mocks the service out, so a bare
  // path would pass here while being dropped in production (see service.test.ts).
  apiUrl: "http://localhost:3000/api/test",
};

// Helper to clear all mock handles
function clearAllMockHandles() {
  if (serviceLogAuditEventMockHandle) serviceLogAuditEventMockHandle.mockClear().mockResolvedValue(undefined);
  if (loggerErrorMockHandle) loggerErrorMockHandle.mockClear();
  vi.mocked(getClientIpFromHeaders).mockResolvedValue("127.0.0.1");
  vi.mocked(headers).mockResolvedValue(new Headers({ "user-agent": "audit-test-agent" }));
  auditGate.enabled = true;
}

describe("queueAuditEvent", () => {
  beforeEach(() => {
    clearAllMockHandles();
  });
  afterEach(() => {
    vi.resetModules(); // Reset if any dynamic imports were used, or for general cleanliness
  });

  test("correctly processes event and its dependencies are called", async () => {
    await OriginalHandler.queueAuditEvent(baseEventParams);
    await flushAfter();
    // queueAuditEvent runs the module's real event builder; only its dependencies are mocked.
    expect(serviceLogAuditEventMockHandle).toHaveBeenCalled();
    // Add more specific assertions on what serviceLogAuditEventMockHandle was called with if necessary
    const logCall = serviceLogAuditEventMockHandle.mock.calls[0][0];
    expect(logCall.action).toBe(baseEventParams.action);
  });

  test("handles errors from buildAndLogAuditEvent dependencies", async () => {
    const testError = new Error("Service error in test");
    serviceLogAuditEventMockHandle.mockImplementationOnce(() => {
      throw testError;
    });
    await OriginalHandler.queueAuditEvent(baseEventParams);
    await flushAfter();
    // queueAuditEvent should catch errors from buildAndLogAuditEvent and log them
    // buildAndLogAuditEvent in turn logs errors from its dependencies
    expect(loggerErrorMockHandle).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.any(String) },
      "Failed to create audit log event"
    );
    expect(serviceLogAuditEventMockHandle).toHaveBeenCalled();
  });

  test("does nothing when audit logging is disabled, not even the IP read", async () => {
    auditGate.enabled = false;
    await OriginalHandler.queueAuditEvent(baseEventParams);
    await flushAfter();
    expect(serviceLogAuditEventMockHandle).not.toHaveBeenCalled();
    expect(vi.mocked(getClientIpFromHeaders)).not.toHaveBeenCalled();
  });

  test("returns before the licence check settles, then logs with the time of the call", async () => {
    let settleGate!: (enabled: boolean) => void;
    vi.mocked(getIsAuditLogsEnabled).mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (settleGate = resolve))
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-20T10:00:00.000Z"));
      const outcome = await Promise.race([
        OriginalHandler.queueAuditEvent(baseEventParams).then(() => "returned"),
        new Promise((resolve) => setTimeout(() => resolve("still waiting on the licence"), 50)),
      ]);
      expect(outcome).toBe("returned");
      expect(serviceLogAuditEventMockHandle).not.toHaveBeenCalled();

      vi.setSystemTime(new Date("2026-10-20T10:00:30.000Z"));
      settleGate(true);
      await flushAfter();
    } finally {
      vi.useRealTimers();
    }
    expect(serviceLogAuditEventMockHandle).toHaveBeenCalledWith(
      expect.objectContaining({ timestamp: "2026-10-20T10:00:00.000Z" })
    );
  });

  test("rejects, rather than throws, when after() is called outside a request scope", async () => {
    const scopeError = new Error("after() was called outside a request scope");
    vi.mocked(after).mockImplementationOnce(() => {
      throw scopeError;
    });
    let pending: Promise<void> | undefined;
    expect(() => {
      pending = OriginalHandler.queueAuditEvent(baseEventParams);
    }).not.toThrow();
    await expect(pending).rejects.toBe(scopeError);
  });

  test("preserves the audit event when the deferred IP read fails", async () => {
    const ipError = new Error("headers unavailable");
    vi.mocked(getClientIpFromHeaders).mockRejectedValueOnce(ipError);
    await OriginalHandler.queueAuditEvent(baseEventParams);
    await flushAfter();
    expect(serviceLogAuditEventMockHandle).toHaveBeenCalledWith(
      expect.objectContaining({ ipAddress: "untrusted-client-ip", userAgent: "audit-test-agent" })
    );
  });

  // A v2 delete whose old record could not be read passes `oldObject: null`. The placeholder string it
  // passed before became the event's `changes`, which the schema rejects, so the event was dropped.
  test("queues a valid event for a delete whose old record could not be read", async () => {
    await OriginalHandler.queueAuditEvent({
      ...baseEventParams,
      action: "deleted",
      oldObject: null,
      newObject: undefined,
    });
    await flushAfter();

    const event = serviceLogAuditEventMockHandle.mock.calls[0][0];
    expect(event).not.toHaveProperty("changes");
    expect(ZAuditLogEventSchema.safeParse(event).success).toBe(true);
  });
});

describe("queueAuditEventBackground", () => {
  beforeEach(() => {
    clearAllMockHandles();
  });
  afterEach(() => {
    vi.resetModules();
  });

  test("correctly processes event in background and dependencies are called", async () => {
    await OriginalHandler.queueAuditEventBackground(baseEventParams);
    await new Promise(setImmediate); // Wait for setImmediate to run
    expect(serviceLogAuditEventMockHandle).toHaveBeenCalled();
    const logCall = serviceLogAuditEventMockHandle.mock.calls[0][0];
    expect(logCall.action).toBe(baseEventParams.action);
  });

  test("retains its snapshot after request headers stop being readable", async () => {
    await OriginalHandler.queueAuditEventBackground(baseEventParams);
    vi.mocked(headers).mockRejectedValue(new Error("request has ended"));
    await new Promise(setImmediate);
    expect(serviceLogAuditEventMockHandle).toHaveBeenCalledWith(
      expect.objectContaining({
        ipAddress: "127.0.0.1",
        userAgent: "audit-test-agent",
      })
    );
    expect(headers).toHaveBeenCalledTimes(1);
  });

  test("does not write when the licence gate disables audit logging", async () => {
    auditGate.enabled = false;
    await OriginalHandler.queueAuditEventBackground(baseEventParams);
    await new Promise(setImmediate);
    expect(serviceLogAuditEventMockHandle).not.toHaveBeenCalled();
  });

  test("preserves the audit event when the IP read fails", async () => {
    const ipError = new Error("headers unavailable");
    vi.mocked(getClientIpFromHeaders).mockRejectedValueOnce(ipError);
    await OriginalHandler.queueAuditEventBackground(baseEventParams);
    await new Promise(setImmediate);
    expect(serviceLogAuditEventMockHandle).toHaveBeenCalledWith(
      expect.objectContaining({ ipAddress: "untrusted-client-ip", userAgent: "audit-test-agent" })
    );
  });
});

describe("queueAuditEventWithoutRequest", () => {
  beforeEach(() => {
    clearAllMockHandles();
  });
  afterEach(() => {
    vi.resetModules();
  });

  test("logs audit events without reading request headers", async () => {
    await OriginalHandler.queueAuditEventWithoutRequest({
      ...baseEventParams,
      requestMetadata: { ipAddress: "203.0.113.7", userAgent: "deferred-agent" },
    });

    expect(serviceLogAuditEventMockHandle).toHaveBeenCalledWith(
      expect.objectContaining({ ipAddress: "203.0.113.7", userAgent: "deferred-agent" })
    );
    expect(vi.mocked(getClientIpFromHeaders)).not.toHaveBeenCalled();
  });

  test("system events carry explicit unknown metadata without reading headers", async () => {
    await OriginalHandler.queueAuditEventWithoutRequest({ ...baseEventParams, userType: "system" });
    expect(serviceLogAuditEventMockHandle).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { id: "u1", type: "system" },
        ipAddress: "unknown",
        userAgent: "unknown",
      })
    );
    expect(getClientIpFromHeaders).not.toHaveBeenCalled();
  });

  test("does nothing when audit logging is disabled", async () => {
    auditGate.enabled = false;
    await OriginalHandler.queueAuditEventWithoutRequest(baseEventParams);
    expect(serviceLogAuditEventMockHandle).not.toHaveBeenCalled();
  });
});

describe("v3 and MCP audit emission", () => {
  beforeEach(clearAllMockHandles);

  test.each(["success", "failure"] as const)(
    "retains metadata for %s API-key and MCP events",
    async (status) => {
      const { logger } = await import("@formbricks/logger");
      await queueV3AuditLog(
        {
          ...baseEventParams,
          userId: "api-key-1",
          userType: "api",
          status,
          apiUrl: "https://app.example.com/api/mcp",
        },
        "request-1",
        logger.withContext({})
      );
      await flushAfter();
      expect(serviceLogAuditEventMockHandle).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: { id: "api-key-1", type: "api" },
          status,
          ipAddress: "127.0.0.1",
          userAgent: "audit-test-agent",
          ...(status === "failure" ? { eventId: "request-1" } : {}),
        })
      );
    }
  );
});

describe("apiUrl and changes in the written event (ENG-3269)", () => {
  beforeEach(clearAllMockHandles);

  const writtenEvent = async (input: Partial<OriginalHandler.TAuditEventInput>) => {
    await OriginalHandler.queueAuditEventWithoutRequest({ ...baseEventParams, ...input });
    expect(serviceLogAuditEventMockHandle).toHaveBeenCalledTimes(1);
    const event = serviceLogAuditEventMockHandle.mock.calls[0][0];
    // The service validates the event before it is written; a sanitized URL must still pass.
    expect(ZAuditLogEventSchema.safeParse(event).success).toBe(true);
    return { event, serialized: JSON.stringify(event) };
  };

  test("drops query parameters outside the allowlist, whatever their name", async () => {
    const { event, serialized } = await writtenEvent({
      apiUrl:
        "https://app.example.com/api/v1/management/responses?surveyId=s1&email=jane%40example.com&x_signature=sig-123&limit=10",
    });

    expect(event.apiUrl).toBe("https://app.example.com/api/v1/management/responses");
    for (const leaked of ["jane", "sig-123", "surveyId", "limit"]) {
      expect(serialized).not.toContain(leaked);
    }
  });

  test("keeps createdFrom, the one query parameter the audit trail relies on", async () => {
    const { event } = await writtenEvent({
      apiUrl: "https://app.example.com/api/v3/surveys?createdFrom=template&apiKey=fbk_secret",
    });

    expect(event.apiUrl).toBe("https://app.example.com/api/v3/surveys?createdFrom=template");
  });

  test("keeps the storage route's identity but not the file name in its path", async () => {
    const { event, serialized } = await writtenEvent({
      apiUrl: "https://app.example.com/storage/ws1/private/folder/jane-doe-passport.pdf?token=abc",
    });

    expect(event.apiUrl).toBe("https://app.example.com/storage/ws1/private/redacted");
    expect(serialized).not.toContain("passport");
  });

  test("leaves apiUrl out rather than writing a value that is not a URL", async () => {
    const { event } = await writtenEvent({ apiUrl: "/api/relative?token=abc" });
    expect(event.apiUrl).toBeUndefined();
  });

  test("redacts camelCase, snake_case, kebab-case, nested and array credential fields in changes", async () => {
    const { serialized, event } = await writtenEvent({
      oldObject: undefined,
      newObject: {
        accessToken: "at-1",
        refresh_token: "rt-1",
        "client-secret": "cs-1",
        config: { webhookSecret: "ws-1", newPassword: "pw-1" },
        integrations: [{ idToken: "it-1" }, { apiKey: "ak-1" }],
        surveyName: "Churn survey",
        credentialPasswordsCleared: 1,
        allowOrganizationOnlyApiKey: true,
      },
    });

    for (const secret of ["at-1", "rt-1", "cs-1", "ws-1", "pw-1", "it-1", "ak-1"]) {
      expect(serialized).not.toContain(secret);
    }
    // Route identity and non-secret change metadata stay readable.
    expect(event.apiUrl).toBe("http://localhost:3000/api/test");
    expect(event.changes).toMatchObject({
      surveyName: "Churn survey",
      credentialPasswordsCleared: 1,
      allowOrganizationOnlyApiKey: true,
    });
  });
});
