import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  TWO_FACTOR_SETUP_CONFIRMATION_IN_APP_CODE,
  refuseHttpSetupConfirmationBeforeHandler,
} from "./two-factor-setup-confirmation-gate";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), findTwoFactor: vi.fn() }));

vi.mock("@formbricks/database", () => ({ prisma: { twoFactor: { findUnique: mocks.findTwoFactor } } }));

vi.mock("server-only", () => ({}));
vi.mock("better-auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth/api")>()),
  getAuthoritativeSessionFromCtx: mocks.getSession,
}));

type TCtx = Parameters<typeof refuseHttpSetupConfirmationBeforeHandler>[0];
const ctx = (overrides: { path?: string; request?: Request | undefined } = {}) =>
  ({
    path: "/two-factor/verify-totp",
    request: new Request("http://localhost/api/auth/two-factor/verify-totp", { method: "POST" }),
    ...overrides,
  }) as unknown as TCtx;

describe("refuseHttpSetupConfirmationBeforeHandler (ENG-1825)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "user_1" } });
    mocks.findTwoFactor.mockResolvedValue({ verified: false });
  });

  test("refuses an HTTP verify-totp that would confirm a pending setup", async () => {
    await expect(refuseHttpSetupConfirmationBeforeHandler(ctx())).rejects.toMatchObject({
      body: { code: TWO_FACTOR_SETUP_CONFIRMATION_IN_APP_CODE },
    });
    expect(mocks.findTwoFactor).toHaveBeenCalledWith({
      where: { userId: "user_1" },
      select: { verified: true },
    });
  });

  test("lets the in-app confirmation through: an in-process call carries no request", async () => {
    await expect(
      refuseHttpSetupConfirmationBeforeHandler(ctx({ request: undefined }))
    ).resolves.toBeUndefined();
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  test("lets the login form through: a sign-in challenge has no session", async () => {
    mocks.getSession.mockResolvedValue(null);

    await expect(refuseHttpSetupConfirmationBeforeHandler(ctx())).resolves.toBeUndefined();
  });

  test.each([
    ["a verified setup", { verified: true }],
    ["no setup", null],
  ])("leaves a session request alone with %s", async (_name, row) => {
    mocks.findTwoFactor.mockResolvedValue(row);

    await expect(refuseHttpSetupConfirmationBeforeHandler(ctx())).resolves.toBeUndefined();
  });

  test("ignores every other path", async () => {
    await expect(
      refuseHttpSetupConfirmationBeforeHandler(ctx({ path: "/two-factor/verify-backup-code" }))
    ).resolves.toBeUndefined();
    expect(mocks.getSession).not.toHaveBeenCalled();
  });
});
