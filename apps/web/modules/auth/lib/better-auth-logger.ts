import "server-only";
import type { BetterAuthOptions } from "better-auth";
import { logger } from "@formbricks/logger";
import { type TLoggableError, loggableError } from "@/lib/utils/loggable-error";
import { getBetterAuthRequestContext } from "./better-auth-request-context";
import { captureInternalAuthFault, getStateErrorCode } from "./better-auth-sentry-capture";

/**
 * Better Auth embeds user email addresses in some log messages — `sign-up.mjs` logs
 * `Sign-up attempt for existing email: <address>` on every duplicate sign-up, at `info`. Today
 * `level: "warn"` suppresses that one, so nothing leaks; but the level is exactly what someone would
 * raise while debugging a sign-up problem, and doing so would start writing customer addresses into
 * our logs. Redacting here rather than relying on the level means raising it stays safe. The domain is
 * kept — it is the part that carries diagnostic value. (ENG-2091)
 *
 * Only the logger needs this: since ENG-2037 (below) Sentry receives a real `Error` object or nothing,
 * never a string built from `message`.
 */
/**
 * Local part is a negated class that EXCLUDES `@`, so the run can only end where the `@` actually is —
 * the engine has no ambiguous split to backtrack through. Domain labels likewise exclude `.`. Both are
 * length-bounded (RFC 5321 limits: 64 for the local part, 63 per label), which caps the work per start
 * position regardless of input. An enumerated local-part class that included `.` would be
 * super-linear on a long run with no `@` in it.
 */
const EMAIL_IN_MESSAGE = /[^\s@]{1,64}@([\w-]{1,63}(?:\.[\w-]{1,63}){1,8})/g;

export const redactEmailsInLogMessage = (message: unknown): unknown =>
  typeof message === "string" ? message.replace(EMAIL_IN_MESSAGE, "[redacted]@$1") : message;

const PRISMA_ERROR_CODE = /^P\d{4}$/;

type TSafeErrorContext = TLoggableError & {
  errorCode?: string;
  causeErrName?: string;
  causeErrStack?: string;
};

/**
 * The name and frames of the fault an error wraps, under `cause*` keys, or nothing. Better Auth's own
 * `BetterAuthError` sets `stack = ""` and better-call's `APIError` keeps only its header, so neither has
 * frames of its own; where one wraps an underlying fault, that fault's frames are the throw site. One
 * level only, and never the message, like `loggableError` itself.
 */
const getWrappedCauseContext = (error: Error): Pick<TSafeErrorContext, "causeErrName" | "causeErrStack"> => {
  if (!(error.cause instanceof Error)) return {};
  const wrapped = loggableError(error.cause);
  if (!("errName" in wrapped)) return {};

  return {
    causeErrName: wrapped.errName,
    ...(wrapped.errStack && { causeErrStack: wrapped.errStack }),
  };
};

/**
 * Error and warning causes reach application logs as `loggableError` writes them: the error's name and
 * stack frames, never its message (ENG-7465). The faults that land here are mostly Better Auth's own
 * classes (`BetterAuthError`, `StateError`, `APIError`), and without their name and a location a
 * self-hoster, who has no Sentry, can't tell where one came from; those classes carry no frames of
 * their own, so the fault they wrap supplies them. Passing the Error to Pino's `err` serializer instead
 * would also emit its message, stack header and enumerable properties, any of which can contain
 * credentials supplied by an upstream provider.
 *
 * `stackFrames` drops the `Name [code]: message` header, so a Prisma code is added on its own, and only
 * when it has the `P####` shape.
 */
const getSafeErrorContext = (cause: Error): TSafeErrorContext => {
  const code = (cause as Error & { code?: unknown }).code;

  return {
    ...loggableError(cause),
    ...(typeof code === "string" && PRISMA_ERROR_CODE.test(code) && { errorCode: code }),
    ...getWrappedCauseContext(cause),
  };
};

const FALLBACK_LOG_LABEL = {
  error: "Better Auth error",
  warn: "Better Auth warning",
  info: "Better Auth info",
} as const;

/**
 * Emit a Better Auth `error`- or `warn`-level log, attaching the safe error context when the entry
 * carried an `Error`. Both levels carry it: self-hosters have no Sentry, so for them the application
 * log is the only copy of an auth fault's cause (ENG-2779).
 *
 * `safeMessage` is `unknown` because Better Auth's logger signature is: the message is usually a
 * string, but a couple of call sites pass the `Error` itself. pino's two-argument form needs a string
 * in the message slot, hence the narrowing — a non-string falls back to a fixed label rather than
 * being stringified, since the `Error` is already carried by the context object.
 */
const logWithSafeCause = (
  contextLogger: ReturnType<typeof logger.withContext>,
  level: "error" | "warn",
  safeMessage: unknown,
  cause: Error | undefined
): void => {
  if (!cause) {
    contextLogger[level](safeMessage);
    return;
  }

  contextLogger[level](
    getSafeErrorContext(cause),
    typeof safeMessage === "string" ? safeMessage : FALLBACK_LOG_LABEL[level]
  );
};

/**
 * Route Better Auth's logger to @formbricks/logger and capture GENUINE internal faults to Sentry in
 * production — replaces auth.ts's placeholder logger (and the route's Sentry.captureException on auth
 * failures).
 *
 * Sentry gating (ENG-2037): Better Auth logs many EXPECTED, handled rejections at `error` level, so
 * "capture everything at error" floods Sentry with non-actionable noise. Two shapes dominate:
 *   1. OAuth callback rejections logged as a bare string code (`logger.error("account_not_linked")`,
 *      `"unable_to_create_user"`, `"unable_to_get_user_info"`, … via `redirectOnError`) — no Error
 *      object; these are client-facing redirects, e.g. our blocked-domain / SSO provisioning gate
 *      rejecting a sign-up. These were the top volume in Sentry (FORMBRICKS-16Q); the SSO gate now
 *      rejects by throwing an APIError, which this branch skips by design (ENG-2537).
 *   2. Credential-path rejections thrown as a Better Auth `APIError` (`FAILED_TO_CREATE_USER`,
 *      `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`, invalid-input codes) — a 4xx-equivalent response, not a
 *      server fault.
 * Neither is an actionable error, so we capture ONLY a real `Error` that is NOT an `APIError` (the
 * genuinely-exceptional class: DB/adapter faults, misconfig, unexpected throws — including the
 * `deadlock detected` DriverAdapterError we watch for ENG-2038). Everything still reaches the local
 * logger, so handled rejections remain visible in logs — they just don't page via Sentry.
 */
export const betterAuthLogger: NonNullable<BetterAuthOptions["logger"]> = {
  // Kept at "warn" so Better Auth's own info/debug chatter stays out of production logs. Raising it is
  // now safe from a PII standpoint — see redactEmailsInLogMessage above.
  level: "warn",
  disableColors: true,
  log: (level, message, ...args: unknown[]) => {
    // Endpoint label for the request being served, or undefined outside the HTTP handler (instance
    // construction, a server-side `auth.api.*` call). Already reduced to a safe label — never a raw
    // path, which on `/reset-password/:token` would be a live credential (better-auth-path-label.ts).
    const request = getBetterAuthRequestContext();
    // BA usually passes the Error as a trailing arg, but a couple of sites pass it as `message`.
    const cause = [...args, message].find((arg): arg is Error => arg instanceof Error);
    const stateErrorCode = getStateErrorCode(cause);
    const oauthStateCookie = stateErrorCode ? request?.oauthStateCookie : undefined;
    const contextLogger = logger.withContext({
      source: "better-auth",
      // Self-hosters have no Sentry, so the label has to reach the application log too — otherwise
      // their copy of this fault stays as untriageable as FORMBRICKS-183 was.
      ...(request && { authPath: request.path, httpMethod: request.method }),
      // The suppressed state rejections survive only in the log, so the code has to be queryable there
      // (ENG-2471). Recorded for every state error, not only the suppressed ones.
      ...(stateErrorCode && { stateErrorCode }),
      // Which of the causes behind a state rejection this callback hit (ENG-6692). Only on a state
      // error: on any other fault the state cookie is beside the point.
      ...(oauthStateCookie && { oauthStateCookie }),
    });
    const safeMessage = redactEmailsInLogMessage(message);
    if (level === "error") {
      logWithSafeCause(contextLogger, "error", safeMessage, cause);
      captureInternalAuthFault(cause, stateErrorCode, request, oauthStateCookie);
    } else if (level === "warn") {
      logWithSafeCause(contextLogger, "warn", safeMessage, cause);
    } else {
      // Without the Error: these levels carry no error context, and pino would serialize an Error passed
      // in the message slot, message included.
      contextLogger.info(typeof safeMessage === "string" ? safeMessage : FALLBACK_LOG_LABEL.info);
    }
  },
};
