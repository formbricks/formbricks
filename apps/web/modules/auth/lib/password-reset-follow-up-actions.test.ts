import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { sendPasswordResetNotifyEmail } from "@/modules/email";
import { auditPasswordReset } from "./better-auth-observability";
import { revokeOAuthGrantsAfterPasswordReset } from "./mcp-grant-revocation";
import { passwordResetFollowUps } from "./password-reset-follow-up-actions";

vi.mock("@formbricks/database", () => ({ prisma: { user: { findUnique: vi.fn() } } }));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/modules/email", () => ({ sendPasswordResetNotifyEmail: vi.fn() }));
vi.mock("./better-auth-observability", () => ({ auditPasswordReset: vi.fn() }));
vi.mock("./mcp-grant-revocation", () => ({ revokeOAuthGrantsAfterPasswordReset: vi.fn() }));

/** The account write a reset that creates the credential row reports: it carries the user. */
const createdCredential = (userId: string) => ({ providerId: "credential", userId });
/** A fresh request context per call: the follow-ups run once per request. */
const resetRequest = () => ({ path: "/reset-password", context: {} });

describe("passwordResetFollowUps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(revokeOAuthGrantsAfterPasswordReset).mockResolvedValue(undefined);
    vi.mocked(auditPasswordReset).mockResolvedValue(undefined);
    vi.mocked(sendPasswordResetNotifyEmail).mockResolvedValue(true);
  });

  test("revokes the grants, mails the notice in the user's locale and audits the reset", async () => {
    vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue({
      email: "a@example.com",
      locale: "de-DE",
    });

    await passwordResetFollowUps(createdCredential("user_1"), resetRequest());

    expect(revokeOAuthGrantsAfterPasswordReset).toHaveBeenCalledWith("user_1");
    expect(sendPasswordResetNotifyEmail).toHaveBeenCalledWith({ email: "a@example.com", locale: "de-DE" });
    expect(auditPasswordReset).toHaveBeenCalledWith("user_1");
  });

  test("falls back to the default locale", async () => {
    vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue({
      email: "a@example.com",
      locale: null,
    });

    await passwordResetFollowUps(createdCredential("user_1"), resetRequest());

    expect(sendPasswordResetNotifyEmail).toHaveBeenCalledWith({ email: "a@example.com", locale: "en-US" });
  });

  test("sends nothing for a user it can't find, and still revokes and audits", async () => {
    vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue(null);

    await passwordResetFollowUps(createdCredential("user_1"), resetRequest());

    expect(sendPasswordResetNotifyEmail).not.toHaveBeenCalled();
    expect(revokeOAuthGrantsAfterPasswordReset).toHaveBeenCalledWith("user_1");
    expect(auditPasswordReset).toHaveBeenCalledWith("user_1");
  });

  test("logs a failed notice without failing the reset, and still revokes and audits", async () => {
    vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue({
      email: "a@example.com",
      locale: null,
    });
    vi.mocked(sendPasswordResetNotifyEmail).mockRejectedValue(new Error("smtp down"));

    await expect(
      passwordResetFollowUps(createdCredential("user_1"), resetRequest())
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1", err: expect.anything() }),
      "Failed to send password-reset notification email"
    );
    expect(auditPasswordReset).toHaveBeenCalledWith("user_1");
    expect(revokeOAuthGrantsAfterPasswordReset).toHaveBeenCalledWith("user_1");
  });

  test("starts the revocation before waiting on the notice", async () => {
    let revocationStartedFirst = false;
    vi.mocked(prisma.user.findUnique, { partial: true }).mockImplementation(() => {
      revocationStartedFirst = vi.mocked(revokeOAuthGrantsAfterPasswordReset).mock.calls.length === 1;
      return Promise.resolve(null);
    });

    await passwordResetFollowUps(createdCredential("user_1"), resetRequest());

    expect(revocationStartedFirst).toBe(true);
  });
});
