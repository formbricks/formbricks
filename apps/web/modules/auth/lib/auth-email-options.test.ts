import { after } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { hashSecret, verifySecret } from "@/lib/crypto";
import { sendPasswordResetLinkEmail, sendVerificationLinkEmail } from "@/modules/email";
import { emailAndPasswordOptions, emailVerificationOptions, getUserLocale } from "./auth-email-options";
import { runAfterEmailVerificationHooks } from "./better-auth-email-verification";
import { isPasswordSignInRequest } from "./better-auth-request-context";
import { isInSignupRequest } from "./signup-request-context";

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@formbricks/database", () => ({ prisma: { user: { findUnique: vi.fn() } } }));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/crypto", () => ({ hashSecret: vi.fn(), verifySecret: vi.fn() }));
vi.mock("@/modules/email", () => ({
  sendPasswordResetLinkEmail: vi.fn(),
  sendVerificationLinkEmail: vi.fn(),
}));
vi.mock("./better-auth-email-verification", () => ({ runAfterEmailVerificationHooks: vi.fn() }));
vi.mock("./better-auth-request-context", () => ({ isPasswordSignInRequest: vi.fn() }));
vi.mock("./signup-request-context", () => ({ isInSignupRequest: vi.fn() }));

const user = { id: "user_1", email: "ada@example.com" };
type SendArgs = Parameters<NonNullable<typeof emailVerificationOptions.sendVerificationEmail>>[0];
const sendVerification = (url = "https://app/verify?token=t") =>
  emailVerificationOptions.sendVerificationEmail({ user, url, token: "t" } as unknown as SendArgs);
const sendReset = () =>
  emailAndPasswordOptions.sendResetPassword({ user, url: "https://app/reset/t", token: "t" } as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue({ locale: "pt-PT" } as never);
  vi.mocked(isInSignupRequest).mockReturnValue(false);
  vi.mocked(isPasswordSignInRequest).mockReturnValue(false);
});

describe("getUserLocale", () => {
  test("is the user's locale, or en-US", async () => {
    expect(await getUserLocale("user_1")).toBe("pt-PT");
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    expect(await getUserLocale("user_1")).toBe("en-US");
  });
});

describe("emailAndPasswordOptions", () => {
  test("keeps the bcrypt hash through the app's own helpers", async () => {
    vi.mocked(hashSecret).mockResolvedValue("hashed");
    vi.mocked(verifySecret).mockResolvedValue(true);

    expect(await emailAndPasswordOptions.password.hash("pw")).toBe("hashed");
    expect(await emailAndPasswordOptions.password.verify({ password: "pw", hash: "h" })).toBe(true);
    expect(verifySecret).toHaveBeenCalledWith("pw", "h");
  });

  test("revokes sessions on reset, asks for verification as configured, and never auto-signs in", () => {
    expect(emailAndPasswordOptions).toMatchObject({
      revokeSessionsOnPasswordReset: true,
      autoSignIn: false,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    });
    expect(emailAndPasswordOptions).not.toHaveProperty("onPasswordReset");
  });

  test("mails the reset link in the user's locale", async () => {
    vi.mocked(sendPasswordResetLinkEmail).mockResolvedValue(true);

    await sendReset();

    expect(sendPasswordResetLinkEmail).toHaveBeenCalledWith(
      expect.objectContaining({ email: user.email, locale: "pt-PT", verifyLink: "https://app/reset/t" })
    );
  });

  test("throws when the mailer reports no delivery", async () => {
    vi.mocked(sendPasswordResetLinkEmail).mockResolvedValue(false);

    await expect(sendReset()).rejects.toThrow("Password reset email was not sent");
  });
});

describe("emailVerificationOptions", () => {
  test("sends on sign-up and sign-in, never auto-signs in, and composes the after-verification hooks", () => {
    expect(emailVerificationOptions).toMatchObject({
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
    });
    expect(emailVerificationOptions.afterEmailVerification).toBe(runAfterEmailVerificationHooks);
  });

  test("awaits the send outside sign-up and sign-in, in the user's locale", async () => {
    vi.mocked(sendVerificationLinkEmail).mockResolvedValue(true);

    await sendVerification();

    expect(after).not.toHaveBeenCalled();
    expect(sendVerificationLinkEmail).toHaveBeenCalledWith({
      email: user.email,
      locale: "pt-PT",
      verifyLink: "https://app/verify?token=t",
    });
  });

  test.each([
    ["sign-up", isInSignupRequest],
    ["password sign-in", isPasswordSignInRequest],
  ])(
    "defers the send past the response inside a %s, and swallows its failure there",
    async (_, inRequest) => {
      vi.mocked(inRequest).mockReturnValue(true);
      vi.mocked(sendVerificationLinkEmail).mockResolvedValue(false);

      await sendVerification();

      expect(sendVerificationLinkEmail).not.toHaveBeenCalled();
      const deferred = vi.mocked(after).mock.calls[0][0] as () => Promise<unknown>;
      await expect(deferred()).resolves.toBeUndefined();
      expect(sendVerificationLinkEmail).toHaveBeenCalledOnce();
    }
  );

  test("logs and rethrows a failed send, with the domain only", async () => {
    vi.mocked(sendVerificationLinkEmail).mockResolvedValue(false);

    await expect(sendVerification()).rejects.toThrow("Verification email was not sent");
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1", emailDomain: "example.com" }),
      "Failed to send verification email"
    );
  });

  test("logs a failed send by error name and frames, never its message", async () => {
    const smtp = new Error("550 5.1.1 <ada@example.com>: Recipient address rejected");
    smtp.stack = `Error: ${smtp.message}\n    at sendMail (/app/smtp.js:12:3)`;
    vi.mocked(sendVerificationLinkEmail).mockRejectedValue(smtp);

    await expect(sendVerification()).rejects.toBe(smtp);
    // One log, with the fixed message as its only text: the error's message goes nowhere else either.
    expect(logger.error).toHaveBeenCalledOnce();
    const [fields, message, ...rest] = vi.mocked(logger.error).mock.calls[0] as unknown[] as [
      Record<string, unknown>,
      string,
      ...unknown[],
    ];
    expect(message).toBe("Failed to send verification email");
    expect(rest).toEqual([]);
    expect(fields).toMatchObject({ userId: "user_1", emailDomain: "example.com" });
    expect(Object.values(fields).some((value) => value instanceof Error)).toBe(false);
    expect(fields).toMatchObject({ errName: "Error", errStack: "    at sendMail (/app/smtp.js:12:3)" });
    expect(JSON.stringify(fields)).not.toContain("ada@example.com");
    expect(JSON.stringify(fields)).not.toContain("Recipient address rejected");
  });

  test("treats a capped send like a sent one, so the cap reveals nothing", async () => {
    vi.mocked(sendVerificationLinkEmail).mockRejectedValue(new TooManyRequestsError("capped"));

    await expect(sendVerification()).resolves.toBeUndefined();
    expect(logger.error).not.toHaveBeenCalled();
  });
});
