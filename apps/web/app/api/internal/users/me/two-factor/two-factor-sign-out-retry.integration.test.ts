import { advanceSteps, sessionTokens, turnOn } from "./__mocks__/two-factor-integration";
import { describe, expect, test, vi } from "vitest";
import type { TTwoFactorSessionRevocationJobData } from "@formbricks/jobs";
import { seedOwner } from "@/integration/api-routes";
import { signIn } from "@/integration/oauth-flow";
import { applySetCookies } from "@/integration/set-cookies";
import { auth } from "@/modules/auth/lib/auth";
import { revokeUserSessionsExcept } from "@/modules/auth/lib/session-revocation";
import { processTwoFactorSessionRevocationJob } from "@/modules/auth/lib/two-factor-session-revocation-job";

const enqueued = vi.hoisted(() => ({ jobs: [] as TTwoFactorSessionRevocationJobData[] }));

// The queue is BullMQ's; what the suite checks is what the job does with what the route hands it.
vi.mock("@formbricks/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@formbricks/jobs")>()),
  enqueueTwoFactorSessionRevocationJob: async (data: TTwoFactorSessionRevocationJobData) => {
    enqueued.jobs.push(data);
    return { id: `job-${enqueued.jobs.length}` };
  },
}));
// An instance whose jobs run, whatever this machine's worker settings.
vi.mock("@/lib/jobs/config", () => ({ getJobsQueueingConfig: () => ({ enabled: true }) }));
// The real revocation, so a test can make the change's own sign-out fail as a session-store outage would.
vi.mock("@/modules/auth/lib/session-revocation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/auth/lib/session-revocation")>();
  return { ...actual, revokeUserSessionsExcept: vi.fn(actual.revokeUserSessionsExcept) };
});

// Past the signed cookie cache, which would answer for a revoked session until it expires.
const tokenOf = async (cookie: string) =>
  (await auth.api.getSession({ headers: new Headers({ cookie }), query: { disableCookieCache: true } }))
    ?.session.token ?? null;

const jobContext = (attempt: number) => ({
  attempt,
  maxAttempts: 8,
  jobId: "job-1",
  jobName: "two-factor-session-revocation.process",
  queueName: "background-jobs",
});

/**
 * Turning 2FA on signs every other session out. When that sign-out fails after the change committed, a
 * background job retries it, against real Postgres and Redis: the sessions from before the change end, the
 * one the change kept and any sign-in after it stay.
 */
describe("the sign-out retry after a two-factor change", () => {
  test("ends the sessions from before the change, and keeps the change's session and a later sign-in", async () => {
    enqueued.jobs.length = 0;
    const owner = await seedOwner("sign-out-retry");
    const { cookie: caller } = await signIn(owner.email, owner.password);
    const { cookie: otherDevice } = await signIn(owner.email, owner.password);
    const otherToken = await tokenOf(otherDevice);
    expect(otherToken).toEqual(expect.any(String));

    vi.mocked(revokeUserSessionsExcept).mockRejectedValueOnce(new Error("Redis down"));
    const { cookie: kept, backupCodes } = await turnOn(owner, caller);
    const keptToken = await tokenOf(kept);
    expect(keptToken).toEqual(expect.any(String));

    // The change's own sign-out failed: the other device is still signed in, and a retry is queued.
    expect(await tokenOf(otherDevice)).toBe(otherToken);
    expect(enqueued.jobs).toEqual([expect.objectContaining({ userId: owner.userId })]);

    // A sign-in after the change, through the challenge it now asks for.
    advanceSteps(1);
    const challenge = await auth.api.signInEmail({
      body: { email: owner.email, password: owner.password },
      asResponse: true,
    });
    const later = await auth.api.verifyBackupCode({
      body: { code: backupCodes[0] },
      headers: { cookie: applySetCookies("", challenge.headers) },
      asResponse: true,
    });
    expect(later.status).toBe(200);
    const laterCookie = applySetCookies("", later.headers);
    const laterToken = await tokenOf(laterCookie);
    expect(laterToken).toEqual(expect.any(String));

    await processTwoFactorSessionRevocationJob(enqueued.jobs[0], jobContext(1));

    // Gone from Redis too, not only the row: Better Auth no longer resolves the other device's session.
    expect(await tokenOf(otherDevice)).toBeNull();
    expect(await tokenOf(kept)).toBe(keptToken);
    expect(await tokenOf(laterCookie)).toBe(laterToken);
    expect((await sessionTokens(owner.userId)).sort()).toEqual([keptToken, laterToken].sort());

    // A second run, as a retry after a lost acknowledgement would be, changes nothing.
    await processTwoFactorSessionRevocationJob(enqueued.jobs[0], jobContext(2));
    expect((await sessionTokens(owner.userId)).sort()).toEqual([keptToken, laterToken].sort());
  });

  test("queues nothing when the change's own sign-out succeeds", async () => {
    enqueued.jobs.length = 0;
    const owner = await seedOwner("sign-out-no-retry");
    const { cookie } = await signIn(owner.email, owner.password);

    await turnOn(owner, cookie);

    expect(enqueued.jobs).toHaveLength(0);
  });
});
