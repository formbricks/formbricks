import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { BootstrapAdminMarker } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { SETUP_TOKEN_INVALID_ERROR_CODE } from "@formbricks/types/errors";
import { POST as verifySetupToken } from "@/app/api/internal/setup-token-verifications/route";
import { POST as postSignup } from "@/app/api/internal/signups/route";
import { flushAfter } from "@/integration/after";
import { postToPreLoginRoute } from "@/integration/pre-login-routes";
import { resetDb } from "@/integration/reset-db";
import { SIGNUP_ENABLED } from "@/lib/constants";
import { symmetricEncrypt } from "@/lib/crypto";
import { markInstanceSetupCompleted } from "@/lib/instance/service";
import { ensureGeneratedSetupToken, getSetupToken } from "@/lib/instance/setup-token";
import { announceSetupToken, announceSetupTokenOnBoot } from "@/lib/instance/setup-token-announcement";
import { auth } from "@/modules/auth/lib/auth";
import { SETUP_PROOF_COOKIE_NAME } from "@/modules/auth/lib/setup-authorization";
import { gateSsoProvisioning } from "@/modules/ee/sso/lib/sso-provisioning";

/**
 * ENG-7531 against real Postgres: a self-hosted instance with no `SETUP_TOKEN` set. What a mocked database
 * can't show is that replicas agree on one token, that it survives a restart and a late migration, and that
 * the transaction which finishes setup removes it.
 */
vi.unmock("@/lib/instance/setup-token");

// Set rather than inherited: a developer's `.env` may carry any of these (see signup-bootstrap-race).
vi.hoisted(() => {
  process.env.IS_FORMBRICKS_CLOUD = "0";
  process.env.E2E_TESTING = "0";
  process.env.SETUP_TOKEN = "";
});

const browser = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = browser.cookies.get(name);
        return value === undefined ? undefined : { name, value };
      },
      getAll: () => [...browser.cookies].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => browser.cookies.set(name, value),
      delete: (name: string) => browser.cookies.delete(name),
    }),
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);

const signUp = (email: string, setupToken?: string) =>
  postToPreLoginRoute(postSignup, "/api/internal/signups", {
    name: "Admin",
    email,
    password: "Bootstrap-Passw0rd!",
    setupToken,
  });
const enterToken = (token: string) =>
  postToPreLoginRoute(verifySetupToken, "/api/internal/setup-token-verifications", { token });

let printed = "";
const printedToken = () => /^setup_token=([0-9a-f]{64})$/m.exec(printed)?.[1];

beforeEach(async () => {
  await resetDb();
  browser.cookies.clear();
  printed = "";
  const write = process.stdout.write.bind(process.stdout);
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string, ...rest: never[]) => {
    if (!chunk.includes("setup_token=")) return write(chunk, ...rest);
    printed += chunk;
    return true;
  }) as never);
});
afterEach(async () => {
  await flushAfter();
  vi.mocked(process.stdout.write).mockRestore();
});

describe("the generated token (real Postgres)", () => {
  test("replicas that boot together agree on one token, stored encrypted", async () => {
    expect(SIGNUP_ENABLED).toBe(false);

    const tokens = await Promise.all(Array.from({ length: 20 }, () => ensureGeneratedSetupToken()));

    expect(new Set(tokens).size).toBe(1);
    const rows = await prisma.instanceSetupToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].encryptedToken).not.toContain(tokens[0]);
  });

  test("a restart prints the same token again", async () => {
    await announceSetupToken();
    const first = printedToken();
    printed = "";
    await announceSetupToken();

    expect(first).toBeDefined();
    expect(printedToken()).toBe(first);
  });

  test("a changed ENCRYPTION_KEY replaces the token, once across replicas", async () => {
    await prisma.instanceSetupToken.create({
      data: { encryptedToken: symmetricEncrypt("old-token", "fedcba9876543210".repeat(4)) },
    });

    const tokens = await Promise.all(Array.from({ length: 10 }, () => ensureGeneratedSetupToken()));

    expect(new Set(tokens).size).toBe(1);
    expect(await getSetupToken()).toBe(tokens[0]);
  });

  test("prints the token once a late migration has created the table", async () => {
    const warn = vi.spyOn(logger, "warn");
    await prisma.$executeRaw`ALTER TABLE "InstanceSetupToken" RENAME TO "InstanceSetupToken_late"`;
    let announced: Promise<void>;
    try {
      announced = announceSetupTokenOnBoot();
      // Logged when the first attempt has failed, so only a retry can print the token below.
      await vi.waitFor(
        () =>
          expect(warn).toHaveBeenCalledWith(
            expect.anything(),
            expect.stringContaining("retrying in the background")
          ),
        { timeout: 5_000 }
      );
      expect(printedToken()).toBeUndefined();
    } finally {
      warn.mockRestore();
      await prisma.$executeRaw`ALTER TABLE "InstanceSetupToken_late" RENAME TO "InstanceSetupToken"`;
    }
    await announced;

    expect(printedToken()).toBe(await getSetupToken());
  });

  test("finishing setup removes the token, and the next boot prints nothing", async () => {
    await announceSetupToken();
    printed = "";
    await markInstanceSetupCompleted();

    expect(await prisma.instanceSetupToken.count()).toBe(0);
    await announceSetupToken();
    expect(printed).toBe("");
    expect(await prisma.instanceSetupToken.count()).toBe(0);
  });
});

describe("claiming a fresh instance (real Postgres)", () => {
  test("refuses a sign-up without the token, and through Better Auth directly", async () => {
    await announceSetupToken();

    expect(await signUp("intruder@example.com")).toMatchObject({
      status: 422,
      error: SETUP_TOKEN_INVALID_ERROR_CODE,
    });
    expect((await signUp("intruder@example.com", "not-the-token")).status).toBe(422);
    await expect(
      auth.api.signUpEmail({
        body: { email: "intruder@example.com", password: "Bootstrap-Passw0rd!", name: "Intruder" },
        headers: new Headers(),
      })
    ).rejects.toMatchObject({ status: "FORBIDDEN" });
    expect(await prisma.user.count()).toBe(0);
  });

  test("stays closed before any token exists", async () => {
    expect((await enterToken("0".repeat(64))).status).toBe(422);
    expect((await signUp("intruder@example.com", "0".repeat(64))).status).toBe(422);
    expect(await prisma.user.count()).toBe(0);
  });

  test("the printed token, entered once, lets the browser create the administrator", async () => {
    await announceSetupToken();
    expect((await enterToken(printedToken() ?? "")).status).toBe(204);

    expect((await signUp("admin@example.com")).status).toBe(200);

    expect(await prisma.user.findMany({ select: { email: true, isBootstrapAdmin: true } })).toEqual([
      { email: "admin@example.com", isBootstrapAdmin: BootstrapAdminMarker.bootstrapAdmin },
    ]);
    expect(await prisma.instanceSetup.count()).toBe(1);
    expect(await prisma.instanceSetupToken.count()).toBe(0);
  });

  test("a script can send the token with the sign-up", async () => {
    await announceSetupToken();
    expect((await signUp("admin@example.com", printedToken())).status).toBe(200);
    expect(await prisma.user.count()).toBe(1);
  });

  test("two people with the token create one administrator", async () => {
    await announceSetupToken();
    const token = printedToken();

    await Promise.all([signUp("first@example.com", token), signUp("second@example.com", token)]);

    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.instanceSetupToken.count()).toBe(0);
  });

  test("SSO needs the proof, and the proof ends with setup", async () => {
    await announceSetupToken();
    const claim = (setupProof?: string) =>
      gateSsoProvisioning({ email: "admin@example.com", callbackUrl: "", setupProof });

    expect(await claim()).toEqual({ action: "reject", reason: "setup_token_required" });

    await enterToken(printedToken() ?? "");
    const proof = browser.cookies.get(SETUP_PROOF_COOKIE_NAME);
    expect(await claim(proof)).toMatchObject({ action: "provision", isBootstrapAdmin: true });

    await signUp("admin@example.com");
    expect(await claim(proof)).toMatchObject({ action: "reject" });
    expect((await signUp("late@example.com")).status).toBe(422);
  });
});
