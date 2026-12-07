import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { confirmTwoFactorEnrollment, removeTwoFactor, startTwoFactorEnrollment } from "./api-client";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const sent = () => {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, method: init.method, body: JSON.parse(init.body as string) as unknown };
};

describe("2FA api client", () => {
  test("starts a setup with the password and answers the enrollment", async () => {
    const enrollment = {
      totpUri: "otpauth://totp/x?secret=ABC",
      qrCodeDataUrl: "data:image/png;base64,x",
      secret: "ABC",
    };
    fetchMock.mockResolvedValue(json({ data: enrollment }, 201));

    await expect(startTwoFactorEnrollment({ password: "pw" })).resolves.toEqual(enrollment);
    expect(sent()).toEqual({
      url: "/api/internal/users/me/two-factor/enrollment",
      method: "POST",
      body: { password: "pw" },
    });
  });

  test("confirms the setup with a code and answers the backup codes", async () => {
    fetchMock.mockResolvedValue(json({ data: { backupCodes: ["a1b2-c3d4-e5f6-0718"] } }));

    await expect(confirmTwoFactorEnrollment({ code: "123456" })).resolves.toEqual({
      backupCodes: ["a1b2-c3d4-e5f6-0718"],
    });
    expect(sent()).toEqual({
      url: "/api/internal/users/me/two-factor/enrollment/confirmation",
      method: "POST",
      body: { code: "123456" },
    });
  });

  test("turns 2FA off with a backup code and resolves on a 204", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      removeTwoFactor({ password: "pw", backupCode: "a1b2-c3d4-e5f6-0718" })
    ).resolves.toBeUndefined();
    expect(sent()).toEqual({
      url: "/api/internal/users/me/two-factor/removal",
      method: "POST",
      body: { password: "pw", backupCode: "a1b2-c3d4-e5f6-0718" },
    });
  });

  test("a refusal carries its field, code and Retry-After", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ status: 422, detail: "x", invalid_params: [{ name: "code", reason: "x" }] }, 422)
    );
    await expect(removeTwoFactor({ password: "pw", code: "000000" })).rejects.toMatchObject({
      status: 422,
      invalid_params: [{ name: "code", reason: "x" }],
    });

    fetchMock.mockResolvedValueOnce(
      json({ status: 429, detail: "slow down" }, 429, { "Retry-After": "120" })
    );
    const error = await startTwoFactorEnrollment({ password: "pw" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(V3ApiError);
    expect(error).toMatchObject({ status: 429, retryAfter: 120 });
  });
});
