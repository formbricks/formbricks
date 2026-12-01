import {
  USER_ID,
  betterAuthError,
  confirm,
  enabledUser,
  enroll,
  mockUserRow,
  mocks,
  remove,
} from "./__mocks__/two-factor-routes";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { POST as CONFIRM } from "./enrollment/confirmation/route";
import { POST as ENROLL } from "./enrollment/route";
import { POST as REMOVE } from "./removal/route";

/** Rules all three 2FA routes share, and a session that ends while a request runs. */
describe.each([
  ["enrollment", () => enroll({ password: "Correct-horse-1" })],
  ["confirmation", () => confirm({ code: "123456" })],
  ["removal", () => remove({ password: "Correct-horse-1", code: "123456" })],
])("POST %s: rules every 2FA route shares", (_name, send) => {
  test("spends the twoFactorManage budget, and answers 429 with Retry-After when it is spent", async () => {
    mocks.applyRateLimit.mockRejectedValue(new TooManyRequestsError("Too many requests", 1800));

    const response = await send();

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("1800");
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.twoFactorManage, USER_ID);
    // Refused before the audit entry exists (ENG-2872): a 429 is not audited.
    expect(mocks.queueAuditEvent).not.toHaveBeenCalled();
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
  });

  test("refuses an SSO-only account (no password sign-in) with 403", async () => {
    mockUserRow({ ...enabledUser(), accounts: [] });

    const response = await send();

    expect(response.status).toBe(403);
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
    expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);

    expect((await send()).status).toBe(401);
  });

  test("refuses a cross-origin write", async () => {
    const handler = { enrollment: ENROLL, confirmation: CONFIRM, removal: REMOVE }[_name as "enrollment"];
    const response = await handler(
      new NextRequest("http://localhost/api/internal/users/me/two-factor", {
        method: "POST",
        headers: { "Content-Type": "application/json", "sec-fetch-site": "cross-site" },
        body: JSON.stringify({}),
      }),
      {}
    );

    expect(response.status).toBe(403);
    expect(mocks.applyRateLimit).not.toHaveBeenCalled();
  });
});

describe("a session that ends while the request runs", () => {
  test("answers 401 when the session is gone by the time 2FA is turned off", async () => {
    mockUserRow(enabledUser());
    mocks.disableTwoFactor.mockRejectedValue(betterAuthError("UNAUTHORIZED", "UNAUTHORIZED"));

    const response = await remove({ password: "Correct-horse-1", code: "123456" });

    expect(response.status).toBe(401);
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
  });

  test("answers 401 when Better Auth finds neither the session nor a challenge", async () => {
    mockUserRow(enabledUser());
    mocks.verifyBackupCode.mockRejectedValue(betterAuthError("UNAUTHORIZED", "INVALID_TWO_FACTOR_COOKIE"));

    const response = await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" });

    expect(response.status).toBe(401);
    expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
  });
});
