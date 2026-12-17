import { beforeEach, describe, expect, test, vi } from "vitest";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { auditPasswordReset, auditVerificationSessionWithheld } from "./better-auth-user-audit";

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventBackground: vi.fn(),
}));

// A stable context logger, so assertions can read what the module logged.
const contextLoggerMock = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => contextLoggerMock) },
}));

vi.mock("./utils", () => ({
  logAuthAttempt: vi.fn(),
  shouldLogAuthFailure: vi.fn(),
}));

describe("auditPasswordReset (password-reset follow-up audit)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("queues an updated/user audit carrying the password-reset marker", async () => {
    await auditPasswordReset("user-1");

    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "user",
        userId: "user-1",
        targetId: "user-1",
        status: "success",
        userType: "user",
        newObject: { passwordResetMarker: true },
      })
    );
  });

  test("never throws when the audit queue fails, and logs the error's name and frames but not its message", async () => {
    vi.mocked(queueAuditEventBackground).mockRejectedValueOnce(new Error("redis down at user@example.com"));

    await expect(auditPasswordReset("user-1")).resolves.toBeUndefined();
    // Exactly these fields: a raw `err` beside them would carry the message (Pino serializes it, while
    // JSON.stringify drops an Error's non-enumerable `message`, so the check below alone would miss it).
    expect(contextLoggerMock.error).toHaveBeenCalledOnce();
    expect(contextLoggerMock.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.any(String) },
      "Failed to queue password-reset audit event"
    );
    const [[fields]] = contextLoggerMock.error.mock.calls as [[{ errStack: string }, string]];
    expect(fields.errStack).not.toContain("user@example.com");
  });
});

describe("auditVerificationSessionWithheld (ENG-2562)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The reason is the payload's reason for existing: `absent` is the ordinary cross-device click or a
  // mail-scanner prefetch, while `other_user` is a valid intent cookie naming a different account. Both
  // reach this event, and without the reason recorded the distinction cannot be recovered afterwards.
  test.each(["absent", "invalid", "other_user", "grant_failed"])(
    "queues an updated/user audit carrying the withheld marker and the reason %s",
    async (reason) => {
      await auditVerificationSessionWithheld("user-1", reason);

      expect(queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "updated",
          targetType: "user",
          userId: "user-1",
          targetId: "user-1",
          status: "success",
          userType: "user",
          newObject: { verificationSessionWithheldMarker: true, reason },
        })
      );
    }
  );

  // The caller runs inside a verification request that has already flipped `emailVerified`, so a throw
  // out of the audit would 500 a link that verified the user.
  test("never throws when the audit queue fails, and logs the error's name and frames but not its message", async () => {
    vi.mocked(queueAuditEventBackground).mockRejectedValueOnce(new Error("redis down at user@example.com"));

    await expect(auditVerificationSessionWithheld("user-1", "absent")).resolves.toBeUndefined();
    expect(contextLoggerMock.error).toHaveBeenCalledOnce();
    expect(contextLoggerMock.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.stringMatching(/^\s+at /) },
      "Failed to queue withheld-verification-session audit event"
    );
    expect(JSON.stringify(contextLoggerMock.error.mock.calls)).not.toContain("user@example.com");
  });
});
