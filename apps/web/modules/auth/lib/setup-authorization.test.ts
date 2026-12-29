import { addOAuthServerContext, getOAuthState } from "better-auth/api";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getSetupToken, isSetupTokenRequired } from "@/lib/instance/setup-token";
import {
  SETUP_PROOF_COOKIE_OPTIONS,
  SETUP_PROOF_TTL_SECONDS,
  bindSetupProofToSsoSignIn,
  exchangeSetupTokenForProof,
  getBoundSetupProof,
  isSetupAuthorized,
} from "./setup-authorization";

const overrides = vi.hoisted(() => ({ AUTH_SECRET: "test-auth-secret" as string | undefined }));
vi.mock("@/lib/constants", () => ({
  ENCRYPTION_KEY: "0".repeat(64),
  AUTH_URL: "https://forms.example.com",
  get AUTH_SECRET() {
    return overrides.AUTH_SECRET;
  },
}));
vi.mock("@/lib/instance/setup-token", () => ({ getSetupToken: vi.fn(), isSetupTokenRequired: vi.fn() }));

// The shared setup fakes every hash with one value, which would make any two proofs match.
vi.unmock("crypto");
vi.mock("better-auth/api", () => ({ addOAuthServerContext: vi.fn(), getOAuthState: vi.fn() }));

const TOKEN = "ab".repeat(32);

const proofFor = async (token: string): Promise<string> => {
  const proof = await exchangeSetupTokenForProof(token);
  if (!proof) throw new Error("expected a proof");
  return proof;
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-01-01T00:00:00Z") });
  overrides.AUTH_SECRET = "test-auth-secret";
  vi.mocked(isSetupTokenRequired).mockReturnValue(true);
  vi.mocked(getSetupToken).mockResolvedValue(TOKEN);
});
afterEach(() => vi.useRealTimers());

describe("isSetupAuthorized", () => {
  test("accepts the token", async () => {
    await expect(isSetupAuthorized({ setupToken: TOKEN })).resolves.toBe(true);
  });

  test.each([undefined, {}, { setupToken: "" }, { setupToken: "nope" }, { setupToken: `${TOKEN}0` }])(
    "refuses %j",
    async (credentials) => {
      await expect(isSetupAuthorized(credentials)).resolves.toBe(false);
    }
  );

  test("accepts a proof until it expires", async () => {
    const setupProof = await proofFor(TOKEN);
    await expect(isSetupAuthorized({ setupProof })).resolves.toBe(true);

    vi.advanceTimersByTime((SETUP_PROOF_TTL_SECONDS - 1) * 1000);
    await expect(isSetupAuthorized({ setupProof })).resolves.toBe(true);

    vi.advanceTimersByTime(1000);
    await expect(isSetupAuthorized({ setupProof })).resolves.toBe(false);
  });

  test("refuses a proof with a later expiry written into it", async () => {
    const [expiresAt, signature] = (await proofFor(TOKEN)).split(".");
    await expect(isSetupAuthorized({ setupProof: `${Number(expiresAt) + 3600}.${signature}` })).resolves.toBe(
      false
    );
  });

  test.each(["", ".", "99999999999", "99999999999.", "99999999999.x", "NaN.x", "a.b.c"])(
    "refuses the malformed proof %j",
    async (setupProof) => {
      await expect(isSetupAuthorized({ setupProof })).resolves.toBe(false);
    }
  );

  test("a proof ends when the token is replaced or the auth secret changes", async () => {
    const setupProof = await proofFor(TOKEN);

    vi.mocked(getSetupToken).mockResolvedValue("cd".repeat(32));
    await expect(isSetupAuthorized({ setupProof })).resolves.toBe(false);

    vi.mocked(getSetupToken).mockResolvedValue(TOKEN);
    overrides.AUTH_SECRET = "another-auth-secret";
    await expect(isSetupAuthorized({ setupProof })).resolves.toBe(false);
  });

  test("the token itself is not a proof", async () => {
    await expect(isSetupAuthorized({ setupProof: TOKEN })).resolves.toBe(false);
  });

  test("refuses everything while there is no token to compare with", async () => {
    const setupProof = await proofFor(TOKEN);
    vi.mocked(getSetupToken).mockResolvedValue(null);
    await expect(isSetupAuthorized({ setupToken: TOKEN, setupProof })).resolves.toBe(false);
  });

  test("does not let anyone in when the token cannot be read", async () => {
    vi.mocked(getSetupToken).mockRejectedValue(new Error("connection lost"));
    await expect(isSetupAuthorized({ setupToken: TOKEN })).rejects.toThrow("connection lost");
  });

  test("allows anyone where no token is required", async () => {
    vi.mocked(isSetupTokenRequired).mockReturnValue(false);
    await expect(isSetupAuthorized()).resolves.toBe(true);
  });
});

describe("exchangeSetupTokenForProof", () => {
  test("the proof does not contain the token", async () => {
    expect(await proofFor(TOKEN)).not.toContain(TOKEN);
  });

  test("gives nothing for a wrong token, without a stored token, or where none is required", async () => {
    await expect(exchangeSetupTokenForProof("nope")).resolves.toBeNull();
    vi.mocked(getSetupToken).mockResolvedValue(null);
    await expect(exchangeSetupTokenForProof(TOKEN)).resolves.toBeNull();
    vi.mocked(isSetupTokenRequired).mockReturnValue(false);
    await expect(exchangeSetupTokenForProof(TOKEN)).resolves.toBeNull();
  });

  test("the cookie is out of reach of scripts and survives the way back from an identity provider", () => {
    expect(SETUP_PROOF_COOKIE_OPTIONS).toEqual({
      httpOnly: true,
      secure: true,
      path: "/",
      sameSite: "lax",
      maxAge: 600,
    });
  });
});

describe("the proof of an SSO sign-in", () => {
  const startSignIn = async (proof: string | null) => {
    vi.mocked(addOAuthServerContext).mockReset();
    await bindSetupProofToSsoSignIn(proof);
    const serverContext = vi.mocked(addOAuthServerContext).mock.calls[0]?.[0];
    vi.mocked(getOAuthState).mockResolvedValue({ serverContext } as never);
    return serverContext;
  };

  test("counts in the browser that started the sign-in, and only its hash is stored", async () => {
    const proof = await proofFor(TOKEN);
    expect(JSON.stringify(await startSignIn(proof))).not.toContain(proof);
    await expect(getBoundSetupProof(proof)).resolves.toBe(proof);
  });

  test("does not count for a sign-in someone else started", async () => {
    const proof = await proofFor(TOKEN);
    await startSignIn(null);
    await expect(getBoundSetupProof(proof)).resolves.toBeUndefined();
    await startSignIn("another proof");
    await expect(getBoundSetupProof(proof)).resolves.toBeUndefined();
    vi.mocked(getOAuthState).mockResolvedValue(null);
    await expect(getBoundSetupProof(proof)).resolves.toBeUndefined();
  });

  test("a sign-in started with a proof does not count without it", async () => {
    await startSignIn(await proofFor(TOKEN));
    await expect(getBoundSetupProof(null)).resolves.toBeUndefined();
  });
});
