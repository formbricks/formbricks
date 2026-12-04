/**
 * Shared setup for the 2FA route integration suites: the mocks they need (imported first, so they are in
 * place before the routes load), a pinned clock, and helpers that call the routes.
 */
import { generateSync } from "otplib";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { flushAfter } from "@/integration/after";
import { callRoute } from "@/integration/api-routes";
import { resetDb } from "@/integration/reset-db";
import { sendEmail } from "@/modules/email/lib/send-email";
import { POST as CONFIRM } from "../enrollment/confirmation/route";
import { POST as ENROLL } from "../enrollment/route";
import { POST as REMOVE } from "../removal/route";

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
// The mails go out with `after()`; `callRoute` below runs that work once the route has answered.
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);
// The licence is a deployment fact the suite doesn't set up; turning 2FA off never asks for it anyway.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsTwoFactorAuthEnabled: vi.fn(async () => true),
}));
// The real sender and template, with the transport replaced: what reaches it is what would be mailed.
vi.mock("@/modules/email/lib/send-email", () => ({ sendEmail: vi.fn(async () => true) }));
// The route's audit entry, as the wrapper hands it over.
vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>()),
  queueAuditEvent: vi.fn(async () => undefined),
}));
vi.mock("@/modules/email/lib/account-security-emails", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/email/lib/account-security-emails")>();
  return { ...actual, sendTwoFactorChangedEmail: vi.fn(actual.sendTwoFactorChangedEmail) };
});

export const PERIOD_MS = 30_000;
export const T0 = Math.ceil(Date.parse("2026-12-02T00:00:00Z") / PERIOD_MS) * PERIOD_MS + 5_000;

export const codeAt = (secret: string, stepsFromNow = 0): string =>
  generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + 30 * stepsFromNow });
export const advanceSteps = (steps: number) => vi.setSystemTime(Date.now() + steps * PERIOD_MS);

/** A route call, then the work it handed to `after()`, which runs once the response is sent. */
export const callTwoFactorRoute = async (...args: Parameters<typeof callRoute>) => {
  const response = await callRoute(...args);
  await flushAfter();
  return response;
};

/**
 * Whether a `Set-Cookie` removes its cookie, as a browser reads it (RFC 6265 §5.3): a valid `Max-Age` decides
 * (≤ 0 removes) and overrides `Expires`; without one, a past `Expires` removes it.
 */
const expiresCookie = (setCookie: string): boolean => {
  const attributes = new Map(
    setCookie
      .split(";")
      .slice(1)
      .map((part) => {
        const [name, value = ""] = part.trim().split("=");
        return [name.toLowerCase(), value.trim()] as const;
      })
  );
  const maxAge = attributes.get("max-age");
  if (maxAge !== undefined && /^-?\d+$/.test(maxAge)) return Number(maxAge) <= 0;
  const expires = attributes.get("expires");
  return expires !== undefined && Date.parse(expires) <= Date.now();
};

/**
 * The `Cookie` header a browser holds after the response set its cookies on top of `cookie`: a cookie the
 * response expires is dropped, as a browser drops it, and any other replaces the one of the same name.
 */
export const applySetCookies = (cookie: string, headers: Headers): string => {
  const jar = new Map(
    cookie
      .split("; ")
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair] as const)
  );
  for (const setCookie of headers.getSetCookie()) {
    const pair = setCookie.split(";")[0];
    const name = pair.slice(0, pair.indexOf("="));
    if (expiresCookie(setCookie)) jar.delete(name);
    else jar.set(name, pair);
  }
  return [...jar.values()].join("; ");
};

// Better Auth's `token` is the Prisma model's `sessionToken`.
export const sessionTokens = async (userId: string) =>
  (await prisma.session.findMany({ where: { userId }, select: { sessionToken: true } })).map(
    ({ sessionToken }) => sessionToken
  );

export const twoFactorMails = () =>
  vi
    .mocked(sendEmail)
    .mock.calls.map(([mail]) => mail)
    .filter((mail) => mail.emailType === "two_factor_enabled" || mail.emailType === "two_factor_disabled");

/** A user with 2FA on through the routes. Returns the secret, the backup codes and the current cookie. */
export const turnOn = async (owner: { email: string; password: string }, cookie: string) => {
  const enrolled = await callTwoFactorRoute(ENROLL, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/enrollment",
    body: { password: owner.password },
    cookie,
  });
  expect(enrolled.status).toBe(201);
  const { secret } = enrolled.body.data as { secret: string };

  const confirmed = await callTwoFactorRoute(CONFIRM, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/enrollment/confirmation",
    body: { code: codeAt(secret) },
    cookie,
  });
  expect(confirmed.status).toBe(200);
  return {
    secret,
    backupCodes: confirmed.body.data.backupCodes as string[],
    cookie: applySetCookies(cookie, confirmed.headers),
    confirmed,
  };
};

export const removal = (cookie: string, body: Record<string, string>) =>
  callTwoFactorRoute(REMOVE, {
    method: "POST",
    path: "/api/internal/users/me/two-factor/removal",
    body,
    cookie,
  });

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.clearAllMocks();
  vi.mocked(sendEmail).mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
});
