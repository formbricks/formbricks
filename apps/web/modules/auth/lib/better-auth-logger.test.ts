import { BetterAuthError } from "@better-auth/core/error";
import * as Sentry from "@sentry/nextjs";
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { betterAuthLogger, redactEmailsInLogMessage } from "./better-auth-logger";
import { runWithBetterAuthRequestContext } from "./better-auth-request-context";

vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
}));

// Stable context-logger so the betterAuthLogger tests can assert the local log level.
const contextLoggerMock = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => contextLoggerMock) },
}));

// betterAuthLogger only captures to Sentry when SENTRY_DSN && IS_PRODUCTION; force both on for the file.
vi.mock("@/lib/constants", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/constants")>()),
  IS_PRODUCTION: true,
  SENTRY_DSN: "https://examplePublicKey@o0.ingest.sentry.io/0",
}));

describe("redactEmailsInLogMessage (ENG-2091)", () => {
  test("strips the local part from Better Auth's duplicate-sign-up message, keeping the domain", () => {
    // The real message from better-auth's sign-up.mjs, logged at `info` on every duplicate sign-up.
    expect(
      redactEmailsInLogMessage("Sign-up attempt for existing email: alice.smith+tag@corporate.example.com")
    ).toBe("Sign-up attempt for existing email: [redacted]@corporate.example.com");
  });

  test("redacts every address in a message, not just the first", () => {
    expect(redactEmailsInLogMessage("linking a@x.com to b@y.co.uk")).toBe(
      "linking [redacted]@x.com to [redacted]@y.co.uk"
    );
  });

  // The pattern is bounded and its classes exclude the delimiter they end on, so a long run with no
  // `@` cannot cause super-linear backtracking. A future "simplification" back to an enumerated
  // local-part class (which would include `.` and reintroduce the ambiguity) shows up here as a timeout:
  // no wall-clock bound, which a paused runner would trip.
  test("leaves a long address-free run unchanged", () => {
    const run = `${"a.b!c#d$e%f&g'".repeat(4000)}!`;
    expect(redactEmailsInLogMessage(run)).toBe(run);
  });

  test("leaves messages without an address untouched and passes non-strings through", () => {
    expect(redactEmailsInLogMessage("Failed to run background task:")).toBe("Failed to run background task:");
    const err = new Error("boom");
    expect(redactEmailsInLogMessage(err)).toBe(err);
    expect(redactEmailsInLogMessage(undefined)).toBeUndefined();
  });
});

describe("betterAuthLogger (Sentry capture gating, ENG-2037)", () => {
  // Optional on the BetterAuthOptions["logger"] type, but always defined here.
  const log = betterAuthLogger.log!;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Better Auth logs handled OAuth rejections as a bare string code (redirectOnError) — the top Sentry
  // noise source (FORMBRICKS-16Q). These must NOT be captured, only logged locally.
  test.each(["account_not_linked", "unable_to_create_user", "unable_to_get_user_info", "email_not_found"])(
    "does not capture the handled OAuth rejection code %s",
    (code) => {
      log("error", code);

      expect(Sentry.captureException).not.toHaveBeenCalled();
      // The rejection is still visible in the application log.
      expect(contextLoggerMock.error).toHaveBeenCalledWith(code);
    }
  );

  test("does not capture a client-facing APIError (handled 4xx, e.g. FAILED_TO_CREATE_USER)", () => {
    const apiError = new APIError("UNPROCESSABLE_ENTITY", {
      message: "Failed to create user",
      code: "FAILED_TO_CREATE_USER",
    });

    // BA logs this as ("Failed to create user", apiError) on the credential path.
    log("error", "Failed to create user", apiError);

    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(contextLoggerMock.error).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "APIError" }),
      "Failed to create user"
    );
  });

  test("captures an APIError answered as a 500, tagged with its code (an unreadable 2FA setup)", () => {
    const apiError = new APIError("INTERNAL_SERVER_ERROR", {
      message: "This account's two-factor setup can't be read.",
      code: "TWO_FACTOR_UNREADABLE",
    });

    // The router logs a 500 APIError as (e.status, e).
    log("error", "INTERNAL_SERVER_ERROR", apiError);

    expect(Sentry.captureException).toHaveBeenCalledWith(apiError, {
      tags: { component: "better-auth", "auth.error_code": "TWO_FACTOR_UNREADABLE" },
    });
  });

  test("does not capture Better Auth's own 500 APIError, whose cause can carry a raw error", () => {
    const apiError = new APIError("INTERNAL_SERVER_ERROR", { message: "Failed to get session" });
    apiError.cause = new Error("connection to 10.0.0.5 refused");

    log("error", "INTERNAL_SERVER_ERROR", apiError);

    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test("captures a genuine internal fault passed as a trailing arg (DB/adapter error)", () => {
    const dbError = new Error("Better auth was unable to query your database");

    log("error", "Better auth was unable to query your database.\nError: ", dbError);

    // Outside the HTTP handler there is no request context, so the endpoint tags are absent — the
    // capture still happens, which is what keeps `auth.api.*` faults reportable (ENG-2259).
    expect(Sentry.captureException).toHaveBeenCalledWith(dbError, {
      tags: { component: "better-auth" },
    });
  });

  test("captures the deadlock DriverAdapterError so the ENG-2038 signal stays visible", () => {
    // A non-APIError Error must still reach Sentry — this is the signal we watch post-deploy.
    const deadlock = new Error("deadlock detected");

    // Better Auth types `message` as string, but some of its sites pass the Error itself as the
    // message (see betterAuthLogger's cause lookup) — this test exercises exactly that path.
    log("error", deadlock as unknown as string);

    expect(Sentry.captureException).toHaveBeenCalledWith(deadlock, {
      tags: { component: "better-auth" },
    });
  });

  test("warn-level logs are never captured", () => {
    log("warn", "account isn't linked");

    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(contextLoggerMock.warn).toHaveBeenCalledWith("account isn't linked");
  });

  test("logs only the name, frames and Prisma code of a warn-level cause", () => {
    const dbError = Object.assign(new Error("Connection for admin@example.com included token-secret"), {
      code: "P1001",
      databaseUrl: "postgres://user:password-secret@db.example.com/formbricks",
    });
    dbError.stack = "Error: stack-secret";

    log("warn", "OAuth resource seed for admin@example.com failed", dbError);

    expect(Sentry.captureException).not.toHaveBeenCalled();
    // Exactly one line: an extra raw-error log would pass the checks below (Error.message isn't enumerable).
    expect(contextLoggerMock.warn).toHaveBeenCalledOnce();
    // The fixture's stack doesn't start with the real header, so no line is trusted as a frame: only the
    // name and the Prisma code survive.
    expect(contextLoggerMock.warn).toHaveBeenCalledWith(
      { errName: "Error", errorCode: "P1001" },
      "OAuth resource seed for [redacted]@example.com failed"
    );
    expect(JSON.stringify(contextLoggerMock.warn.mock.calls)).not.toMatch(
      /token-secret|password-secret|stack-secret/
    );
  });

  /**
   * ENG-2779: self-hosters have no Sentry, so the application log is their only copy of an auth fault.
   * The error branch carries the same summary the warn branch does, never the raw Error.
   */
  test("logs only the name, frames and Prisma code of an error-level cause", () => {
    const dbError = Object.assign(new Error("Connection for admin@example.com included token-secret"), {
      code: "P1001",
      databaseUrl: "postgres://user:password-secret@db.example.com/formbricks",
    });
    dbError.stack = "Error: stack-secret";

    log("error", "Better auth was unable to query admin@example.com's account", dbError);

    expect(contextLoggerMock.error).toHaveBeenCalledOnce();
    expect(contextLoggerMock.error).toHaveBeenCalledWith(
      { errName: "Error", errorCode: "P1001" },
      "Better auth was unable to query [redacted]@example.com's account"
    );
    expect(JSON.stringify(contextLoggerMock.error.mock.calls)).not.toMatch(
      /token-secret|password-secret|stack-secret/
    );
  });

  /**
   * ENG-7465: the faults that reach these branches are Better Auth's own classes (`BetterAuthError`,
   * `StateError`, `APIError`), so each level has to carry the cause's real name and the frames that say
   * where it was thrown — never the message, which can hold an upstream provider's credentials.
   */
  test.each(["error", "warn"] as const)(
    "a %s-level log carries the cause's name and frames, never its message",
    (level) => {
      const cause = new TypeError("token exchange failed for client_secret=provider-secret");

      log(level, "Better Auth fault", cause);

      const levelLogger = contextLoggerMock[level];
      expect(levelLogger).toHaveBeenCalledOnce();
      const [context, label] = levelLogger.mock.calls[0];
      expect(label).toBe("Better Auth fault");
      expect(context).toEqual({ errName: "TypeError", errStack: expect.any(String) });
      const { errStack } = context as { errStack: string };
      // Every line is a frame, and they point at this file — the location a self-hoster needs.
      expect(errStack.split("\n").every((line) => /^\s+at /.test(line))).toBe(true);
      expect(errStack).toContain("better-auth-logger.test.ts");
      expect(JSON.stringify(levelLogger.mock.calls)).not.toContain("provider-secret");
    }
  );

  /**
   * Better Auth's own `BetterAuthError` sets `stack = ""`, so it has no frames of its own. Where it
   * wraps an underlying fault, that fault's name and frames are the throw site a self-hoster needs.
   */
  test.each(["error", "warn"] as const)(
    "a %s-level BetterAuthError logs its class and its wrapped cause's frames, never a message",
    (level) => {
      const inner = new TypeError("adapter failed for client_secret=inner-secret");
      const cause = new BetterAuthError("token exchange failed for client_secret=provider-secret", {
        cause: inner,
      });

      log(level, "Better Auth fault", cause);

      const levelLogger = contextLoggerMock[level];
      expect(levelLogger).toHaveBeenCalledOnce();
      const [context] = levelLogger.mock.calls[0];
      expect(context).toEqual({
        errName: "BetterAuthError",
        causeErrName: "TypeError",
        causeErrStack: expect.stringContaining("better-auth-logger.test.ts"),
      });
      const serialized = JSON.stringify(levelLogger.mock.calls);
      expect(serialized).not.toContain("provider-secret");
      expect(serialized).not.toContain("inner-secret");
    }
  );

  test("a BetterAuthError without a wrapped cause logs its class alone", () => {
    log("error", "Better Auth fault", new BetterAuthError("no cause for admin@example.com"));

    expect(contextLoggerMock.error).toHaveBeenCalledWith({ errName: "BetterAuthError" }, "Better Auth fault");
  });

  test("keeps each fault's own name, including Better Auth's classes", () => {
    log("error", "TypeError", new TypeError("Cannot read properties of null (reading 'id')"));
    log("error", "Failed to create user", new APIError("UNPROCESSABLE_ENTITY", { message: "nope" }));

    expect(contextLoggerMock.error).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ errName: "TypeError" }),
      "TypeError"
    );
    expect(contextLoggerMock.error).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ errName: "APIError" }),
      "Failed to create user"
    );
  });

  test("an error passed as the message itself is logged under a fixed label, not stringified", () => {
    const deadlock = new Error("deadlock detected for admin@example.com");

    log("error", deadlock as unknown as string);

    expect(contextLoggerMock.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.any(String) },
      "Better Auth error"
    );
    expect(JSON.stringify(contextLoggerMock.error.mock.calls)).not.toContain("admin@example.com");
  });

  // With an Error that an error-level entry would capture, so neither level can capture on it.
  test.each(["info", "debug"] as const)(
    "%s-level logs go to info, without the Error, and are never captured",
    (level) => {
      log(level, "some info", new TypeError("Cannot read properties of null (reading 'id')"));

      expect(Sentry.captureException).not.toHaveBeenCalled();
      expect(contextLoggerMock.info).toHaveBeenCalledOnce();
      expect(contextLoggerMock.info).toHaveBeenCalledWith("some info");
      expect(contextLoggerMock.error).not.toHaveBeenCalled();
      expect(contextLoggerMock.warn).not.toHaveBeenCalled();
    }
  );

  test.each(["info", "debug"] as const)(
    "%s-level logs an Error in the message slot by a fixed label",
    (level) => {
      // Better Auth types the slot as a string, but a couple of its call sites pass the Error itself.
      log(level, new Error("Sign-up attempt for existing email: alice@example.com") as unknown as string);

      expect(contextLoggerMock.info).toHaveBeenCalledOnce();
      expect(contextLoggerMock.info).toHaveBeenCalledWith("Better Auth info");
      expect(Sentry.captureException).not.toHaveBeenCalled();
    }
  );
});

// ENG-2259: Better Auth's router logs a non-APIError as `(e.name, e)` and drops the endpoint, so the
// capture arrived with no transaction, URL or route and FORMBRICKS-183 could not be triaged at all.
// The request context supplies the endpoint; these cases pin that it reaches Sentry AND the local log,
// and that its absence degrades rather than breaking the capture.
describe("betterAuthLogger (request-path tagging, ENG-2259)", () => {
  const log = betterAuthLogger.log!;
  const fault = () => new TypeError("Cannot read properties of null (reading 'id')");

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("tags the capture with the endpoint label and method", () => {
    const cause = fault();

    runWithBetterAuthRequestContext({ path: "/oauth2/userinfo", method: "GET" }, () => {
      log("error", "TypeError", cause);
    });

    expect(Sentry.captureException).toHaveBeenCalledWith(cause, {
      tags: { component: "better-auth", "auth.path": "/oauth2/userinfo", "http.method": "GET" },
    });
  });

  test("puts the endpoint in the local log context too, for self-hosters with no Sentry", () => {
    runWithBetterAuthRequestContext({ path: "/sign-in/email", method: "POST" }, () => {
      log("error", "TypeError", fault());
    });

    // `httpMethod`, not `authMethod`: the latter already means the authentication method
    // (password / sso) in this very file's sign-in audit, and overloading it would mix HTTP verbs
    // into a field self-hosters query for auth methods.
    expect(logger.withContext).toHaveBeenCalledWith({
      source: "better-auth",
      authPath: "/sign-in/email",
      httpMethod: "POST",
    });
  });

  test("still captures, untagged, when there is no request context", () => {
    const cause = fault();

    log("error", "TypeError", cause);

    expect(Sentry.captureException).toHaveBeenCalledWith(cause, {
      tags: { component: "better-auth" },
    });
    // An untagged capture is itself diagnostic: it means the throw did not come through auth.handler.
    // Array form, not `"tags.auth.path"`: vitest reads a dotted string as a property PATH, so it would
    // look for `tags` → `auth` → `path`, a nesting that never exists, and pass whether or not the tag
    // is set. The key is flat — `tags["auth.path"]` — and only the array form escapes the dot.
    const [, captureContext] = vi.mocked(Sentry.captureException).mock.calls[0];
    expect(captureContext).not.toHaveProperty(["tags", "auth.path"]);
    expect(logger.withContext).toHaveBeenCalledWith({ source: "better-auth" });
  });

  test("never forwards the Better Auth message to Sentry, only tags", () => {
    // `redactEmailsInLogMessage` strips emails and nothing else, so a message string is not a safe
    // Sentry payload — a plugin logging a token in one would forward it verbatim. The capture stays
    // `Error` + bounded tags, which is what keeps the module header's claim true.
    const cause = fault();
    const originalMessage = cause.message;
    // Sentry reads the exception's message when it builds the event, so check it at capture time.
    let messageAtCapture: string | undefined;
    vi.mocked(Sentry.captureException).mockImplementationOnce((exception) => {
      messageAtCapture = (exception as Error).message;
      return "event-id";
    });
    runWithBetterAuthRequestContext({ path: "/sign-in/email", method: "POST" }, () => {
      log("error", "failure for reset token faketokenfaketokenfaketoken00001", cause);
    });

    // The exception is the original Error (Sentry reports its own message), not one built from the log line.
    // Exactly one capture, so a second event carrying the token can't hide behind the first.
    expect(Sentry.captureException).toHaveBeenCalledOnce();
    const [captured, captureContext] = vi.mocked(Sentry.captureException).mock.calls[0];
    expect(captured).toBe(cause);
    expect(messageAtCapture).toBe(originalMessage);
    expect(captureContext).toEqual({
      tags: { component: "better-auth", "auth.path": "/sign-in/email", "http.method": "POST" },
    });
    expect(captureContext).not.toHaveProperty("extra");
    expect(JSON.stringify(captureContext)).not.toContain("faketokenfaketokenfaketoken00001");
  });

  test("does not tag a handled APIError into Sentry — the ENG-2037 gate still wins", () => {
    runWithBetterAuthRequestContext({ path: "/sign-in/email", method: "POST" }, () => {
      log("error", "Invalid email or password", new APIError("UNAUTHORIZED", { message: "nope" }));
    });

    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});
