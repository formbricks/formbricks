import { vi } from "vitest";
import { POST as postPasswordResetRequest } from "@/app/api/internal/password-reset-requests/route";
import { flushAfter } from "@/integration/after";
import { postToPreLoginRoute } from "@/integration/pre-login-routes";
import { sendPasswordResetLinkEmail } from "@/modules/email";

/**
 * Requests a reset link the way the forgot-password form does, through the real
 * `POST /api/internal/password-reset-requests`, and returns the token from the mail the harness captured
 * (`integration/setup.ts` mocks the sender). The route mails from `after()` (ENG-3639), so the calling
 * suite must mock `next/server` with `withAfterMock` from `integration/after.ts`.
 */
export const requestPasswordResetToken = async (email: string): Promise<string> => {
  await postToPreLoginRoute(postPasswordResetRequest, "/api/internal/password-reset-requests", { email });
  await flushAfter();
  const link = vi.mocked(sendPasswordResetLinkEmail).mock.calls.at(-1)?.[0].verifyLink ?? "";
  const token = /\/reset-password\/([^?]+)/.exec(link)?.[1];
  if (!token) throw new Error(`No reset token in the captured mail link: "${link}"`);
  return token;
};
