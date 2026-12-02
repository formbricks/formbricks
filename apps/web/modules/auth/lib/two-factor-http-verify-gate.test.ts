import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  TWO_FACTOR_VERIFY_SIGN_IN_ONLY_CODE,
  refuseHttpVerifyWithSessionBeforeHandler,
} from "./two-factor-http-verify-gate";

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("better-auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth/api")>()),
  getAuthoritativeSessionFromCtx: mocks.getSession,
}));

type TCtx = Parameters<typeof refuseHttpVerifyWithSessionBeforeHandler>[0];
const ctx = (overrides: { path?: string; request?: Request | undefined } = {}) =>
  ({
    path: "/two-factor/verify-totp",
    request: new Request("http://localhost/api/auth/two-factor/verify-totp", { method: "POST" }),
    ...overrides,
  }) as unknown as TCtx;

describe("refuseHttpVerifyWithSessionBeforeHandler (ENG-1825)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "user_1" } });
  });

  test.each(["/two-factor/verify-totp", "/two-factor/verify-backup-code"])(
    "refuses an HTTP %s that carries a session",
    async (path) => {
      await expect(refuseHttpVerifyWithSessionBeforeHandler(ctx({ path }))).rejects.toMatchObject({
        statusCode: 403,
        body: { code: TWO_FACTOR_VERIFY_SIGN_IN_ONLY_CODE },
      });
    }
  );

  test("lets the settings routes through: an in-process call carries no request", async () => {
    await expect(
      refuseHttpVerifyWithSessionBeforeHandler(ctx({ request: undefined }))
    ).resolves.toBeUndefined();
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  test("lets the login form through: a sign-in challenge has no session", async () => {
    mocks.getSession.mockResolvedValue(null);

    await expect(refuseHttpVerifyWithSessionBeforeHandler(ctx())).resolves.toBeUndefined();
  });

  test("ignores every other path", async () => {
    await expect(
      refuseHttpVerifyWithSessionBeforeHandler(ctx({ path: "/two-factor/send-otp" }))
    ).resolves.toBeUndefined();
    expect(mocks.getSession).not.toHaveBeenCalled();
  });
});
