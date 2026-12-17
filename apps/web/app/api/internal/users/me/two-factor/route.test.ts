import {
  USER_ID,
  betterAuthError,
  confirm,
  enabledUser,
  enroll,
  mockUserRow,
  mocks,
  pendingUser,
  remove,
} from "./__mocks__/two-factor-routes";
import { prisma } from "@/lib/__mocks__/database";
import { NextRequest } from "next/server";
import qrcode from "qrcode";
import { describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { POST as CONFIRM } from "./enrollment/confirmation/route";
import { POST as ENROLL } from "./enrollment/route";
import {
  TWO_FACTOR_OPERATION_LOCK_MAX_HOLD_MS,
  TWO_FACTOR_OPERATION_LOCK_TTL_MS,
  TWO_FACTOR_OPERATION_LOCK_WAIT_MS,
} from "./lib/operation-lock";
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
    expect(mocks.acquireLock).not.toHaveBeenCalled();
  });

  /** Better Auth's write for this route, the call the lock must cover. */
  const betterAuthCall = () =>
    ({ enrollment: mocks.enableTwoFactor, confirmation: mocks.verifyTOTP, removal: mocks.disableTwoFactor })[
      _name as "enrollment"
    ];
  const readyFor = () => {
    if (_name === "confirmation") mockUserRow(pendingUser());
    if (_name === "removal") mockUserRow(enabledUser());
  };

  test("holds the user's operation lock from before the account is read until after the response is built", async () => {
    readyFor();
    const prismaRead = vi.mocked(prisma.user.findUnique);

    await send();

    expect(mocks.acquireLock).toHaveBeenCalledOnce();
    expect(mocks.acquireLock).toHaveBeenCalledWith(
      `fb:two_factor:${USER_ID}:operation_lock`,
      {
        ttlMs: TWO_FACTOR_OPERATION_LOCK_TTL_MS,
        waitMs: TWO_FACTOR_OPERATION_LOCK_WAIT_MS,
        whenUnavailable: "refuse",
        keepAlive: { maxHoldMs: TWO_FACTOR_OPERATION_LOCK_MAX_HOLD_MS },
      },
      expect.objectContaining({ context: { userId: USER_ID } })
    );
    const acquired = mocks.acquireLock.mock.invocationCallOrder[0];
    const released = mocks.releaseLock.mock.invocationCallOrder[0];
    expect(mocks.releaseLock).toHaveBeenCalledOnce();
    expect(prismaRead.mock.invocationCallOrder[0]).toBeGreaterThan(acquired);
    expect(betterAuthCall().mock.invocationCallOrder[0]).toBeGreaterThan(acquired);
    expect(released).toBeGreaterThan(betterAuthCall().mock.invocationCallOrder.at(-1) ?? Infinity);
  });

  // The last awaited step before each route builds its answer: the QR code, or the other sessions' sign-out.
  const holdLastStep = () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    if (_name === "enrollment") {
      const toDataURL = qrcode.toDataURL.bind(qrcode) as (text: string) => Promise<string>;
      vi.spyOn(qrcode, "toDataURL").mockImplementationOnce((async (text: string) => {
        await held;
        return toDataURL(text);
      }) as never);
    } else {
      mocks.revokeUserSessionsExcept.mockImplementationOnce(async () => {
        await held;
        return 2;
      });
    }
    return finish;
  };

  test("keeps the lock until the last step before the response has finished", async () => {
    readyFor();
    const finish = holdLastStep();
    // Settles with the request whatever it answers, so a failed assertion below still waits for it.
    let joined: Promise<unknown> = Promise.resolve();

    try {
      const pending = send();
      joined = pending.catch(() => undefined);
      await vi.waitFor(() =>
        expect(_name === "enrollment" ? qrcode.toDataURL : mocks.revokeUserSessionsExcept).toHaveBeenCalled()
      );
      expect(mocks.releaseLock).not.toHaveBeenCalled();

      finish();
      expect((await pending).status).toBeLessThan(300);
      expect(mocks.releaseLock).toHaveBeenCalledOnce();
    } finally {
      finish();
      // The request finishes before the spy is restored and the next test resets the mocks it calls; an
      // assertion that failed above is still the error the test reports.
      await joined;
      if (vi.isMockFunction(qrcode.toDataURL)) vi.mocked(qrcode.toDataURL).mockRestore();
    }
  });

  test("gives the lock back when the operation throws", async () => {
    readyFor();
    betterAuthCall().mockRejectedValue(new Error("database went away"));

    expect((await send()).status).toBe(500);
    expect(mocks.releaseLock).toHaveBeenCalledOnce();
  });

  test("answers 409 two_factor_change_in_progress, changing nothing, while another change holds the lock", async () => {
    readyFor();
    mocks.acquireLock.mockResolvedValue({ status: "busy" });

    const response = await send();

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_change_in_progress");
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(betterAuthCall()).not.toHaveBeenCalled();
  });

  test("fails closed with 503 when Redis can't give the lock, changing nothing", async () => {
    readyFor();
    mocks.acquireLock.mockResolvedValue({ status: "unavailable" });

    const response = await send();

    expect(response.status).toBe(503);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(betterAuthCall()).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
    expect(mocks.loggerError).toHaveBeenCalledWith(
      { userId: USER_ID },
      "Two-factor operation lock unavailable; refusing the change"
    );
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
