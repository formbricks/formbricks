import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as createRoute } from "@/app/api/v3/surveys/[surveyId]/invites/route";
import { type TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { getSurveyLinkId } from "@/integration/distribution-fixture";
import { resetDb } from "@/integration/reset-db";

/**
 * The create call's two budgets against real Redis (spec 5.2, "Rate limit for create"): calls and invites
 * per caller, apart from the caller's other calls. A call over either answers 429 with `Retry-After` and
 * makes nothing. The budgets are shrunk here so the boundary is reachable; the real values are pinned by
 * `rate-limit-configs.ts`.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

// The integration setup turns rate limiting off for every suite; this one is about the limits.
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  RATE_LIMITING_DISABLED: false,
}));

// The limiter counts in fixed windows aligned to the wall clock, so both budgets share one window length.
const { WINDOW_SECONDS } = vi.hoisted(() => ({ WINDOW_SECONDS: 60 }));

vi.mock("@/modules/core/rate-limit/rate-limit-configs", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/modules/core/rate-limit/rate-limit-configs")>();
  // Inside the factory, which is hoisted above every declaration of the file. One namespace per run.
  const run = Date.now();
  return {
    rateLimitConfigs: {
      ...original.rateLimitConfigs,
      api: {
        ...original.rateLimitConfigs.api,
        v3SurveyInviteCreateCalls: {
          interval: WINDOW_SECONDS,
          allowedPerInterval: 3,
          namespace: `test:invite-calls:${run}`,
        },
        v3SurveyInvitesCreated: {
          interval: WINDOW_SECONDS,
          allowedPerInterval: 5,
          namespace: `test:invite-rows:${run}`,
        },
      },
    },
  };
});

/**
 * Freeze `Date` one second into the next window. The limiter's windows start on multiples of the interval on
 * the wall clock (`rate-limit.ts`, `getRateLimitWindow`), so calls that straddle a boundary are counted in two
 * windows and the call over the budget gets 201 (ENG-8165). Only `Date` is faked: timers, Redis and Postgres run
 * for real.
 */
const pinClockInsideOneWindow = () => {
  const windowMs = WINDOW_SECONDS * 1000;
  const nextWindowStart = (Math.floor(Date.now() / windowMs) + 1) * windowMs;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(nextWindowStart + 1000);
};

let owner: TApiOwner;
let apiKey: string;
let surveyId: string;
let surveyLinkId: string;

const create = (rows: number) =>
  callRoute(createRoute, {
    method: "POST",
    path: `/api/v3/surveys/${surveyId}/invites`,
    params: { surveyId },
    apiKey,
    body: { distributionId: surveyLinkId, invites: Array.from({ length: rows }, () => ({})) },
  });

beforeEach(async () => {
  await resetDb();
  owner = await seedOwner(`limits${Math.random().toString(36).slice(2, 8)}`);
  apiKey = await createOwnerApiKey(owner);
  const survey = await prisma.survey.create({
    data: { name: "Limits", type: "link", status: "inProgress", workspaceId: owner.workspaceId },
    select: { id: true },
  });
  surveyId = survey.id;
  surveyLinkId = await getSurveyLinkId(surveyId);
  await synchronizeAuthzedIntegrationFixture();
  pinClockInsideOneWindow();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the create call's rate limits", () => {
  test("a call over the invite budget answers 429 with Retry-After and makes nothing", async () => {
    expect((await create(4)).status).toBe(201);

    const over = await create(2);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(4);

    // The row that fits is still there to spend.
    expect((await create(1)).status).toBe(201);
  });

  test("a call over the call budget answers 429 and makes nothing", async () => {
    for (let i = 0; i < 3; i += 1) expect((await create(1)).status).toBe(201);

    const over = await create(1);
    expect(over.status).toBe(429);
    expect(over.headers.get("Retry-After")).not.toBeNull();
    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(3);
  });
});
