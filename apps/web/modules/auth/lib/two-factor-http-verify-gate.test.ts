import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  TWO_FACTOR_VERIFY_SIGN_IN_ONLY_CODE,
  refuseHttpVerifyWithSessionBeforeHandler,
} from "./two-factor-http-verify-gate";

const mocks = vi.hoisted(() => ({ getSignedCookie: vi.fn() }));

vi.mock("server-only", () => ({}));

type TCtx = Parameters<typeof refuseHttpVerifyWithSessionBeforeHandler>[0];
const ctx = (overrides: { path?: string; request?: Request | undefined } = {}) =>
  ({
    path: "/two-factor/verify-totp",
    request: new Request("http://localhost/api/auth/two-factor/verify-totp", { method: "POST" }),
    getSignedCookie: mocks.getSignedCookie,
    context: { secret: "auth-secret", authCookies: { sessionToken: { name: "fb.session_token" } } },
    ...overrides,
  }) as unknown as TCtx;

describe("refuseHttpVerifyWithSessionBeforeHandler (ENG-1825)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSignedCookie.mockResolvedValue("session-token");
  });

  test.each(["/two-factor/verify-totp", "/two-factor/verify-backup-code"])(
    "refuses an HTTP %s that carries a session",
    async (path) => {
      await expect(refuseHttpVerifyWithSessionBeforeHandler(ctx({ path }))).rejects.toMatchObject({
        statusCode: 403,
        body: { code: TWO_FACTOR_VERIFY_SIGN_IN_ONLY_CODE },
      });
      expect(mocks.getSignedCookie).toHaveBeenCalledWith("fb.session_token", "auth-secret");
    }
  );

  test("lets the settings routes through: an in-process call carries no request", async () => {
    await expect(
      refuseHttpVerifyWithSessionBeforeHandler(ctx({ request: undefined }))
    ).resolves.toBeUndefined();
    expect(mocks.getSignedCookie).not.toHaveBeenCalled();
  });

  test("lets the login form through: a sign-in challenge carries no signed session cookie", async () => {
    mocks.getSignedCookie.mockResolvedValue(null);

    await expect(refuseHttpVerifyWithSessionBeforeHandler(ctx())).resolves.toBeUndefined();
  });

  test("ignores every other path", async () => {
    await expect(
      refuseHttpVerifyWithSessionBeforeHandler(ctx({ path: "/two-factor/send-otp" }))
    ).resolves.toBeUndefined();
    expect(mocks.getSignedCookie).not.toHaveBeenCalled();
  });
});
