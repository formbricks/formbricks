import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as postCheck } from "@/app/api/internal/link-survey-continuation-checks/route";
import { POST as postContinue } from "@/app/api/internal/link-survey-continuations/route";
import { POST as postResponse } from "@/app/api/v2/client/[workspaceId]/responses/route";
import { seedDistribution } from "@/integration/distribution-fixture";
import { resetDb } from "@/integration/reset-db";
import { INVITE_FIXTURE_QUESTIONS as Q, seedInviteSurvey } from "@/integration/survey-invite-fixture";
import { POST as postRestart } from "./route";

/**
 * "Progress saved" and Restart on a survey link (ADR 0122, 0124) against real Postgres: when the server
 * confirms that a browser kept the key, and what is left of the key and the response after Restart.
 */

vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: vi.fn(() => Promise.resolve()) }));
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };
const CROSS_SITE = { "sec-fetch-site": "cross-site", origin: "https://other.example" };

const call = (
  route: typeof postRestart,
  path: string,
  body: Record<string, unknown>,
  cookie?: string,
  site: Record<string, string> = SAME_ORIGIN
) =>
  route(
    new NextRequest(`http://localhost/api/internal/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...site, ...(cookie && { cookie }) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({}) }
  );

const setup = async () => {
  const fixture = await seedInviteSurvey();
  const distributionId = await seedDistribution(fixture);

  const answer = async (linkAnswers?: string) => {
    const response = await postResponse(
      new NextRequest(`http://localhost/api/v2/client/${fixture.workspaceId}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json", ...SAME_ORIGIN },
        body: JSON.stringify({
          surveyId: fixture.surveyId,
          distributionId,
          finished: false,
          data: { [Q.rating]: "Fine" },
          requestContinueKey: true,
          linkAnswers,
        }),
      }),
      { params: Promise.resolve({ workspaceId: fixture.workspaceId }) }
    );
    const { data } = (await response.json()) as { data: { id: string } };
    return { id: data.id, cookie: response.headers.getSetCookie()[0].split(";")[0] };
  };
  const canContinue = async (responseId: string, cookie?: string, link = distributionId) => {
    const response = await call(
      postCheck,
      "link-survey-continuation-checks",
      { distributionId: link, responseId },
      cookie
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { data: { canContinue: boolean } }).data.canContinue;
  };
  const restart = (
    responseId: string,
    cookie?: string,
    { link = distributionId, site }: { link?: string; site?: Record<string, string> } = {}
  ) => call(postRestart, "link-survey-restarts", { distributionId: link, responseId }, cookie, site);
  const comeBack = async (cookie: string) => {
    const response = await call(
      postContinue,
      "link-survey-continuations",
      { surveyId: fixture.surveyId, distributionId },
      cookie
    );
    return ((await response.json()) as { data: { continuedResponse: { id: string } | null } }).data
      .continuedResponse;
  };
  return { fixture, distributionId, answer, canContinue, restart, comeBack };
};

const stored = (id: string) => prisma.response.findUniqueOrThrow({ where: { id } });

/** The delete warning reads this column too: a response without a hash is no longer in progress. */
const storedKeyHash = async (id: string) =>
  (await prisma.response.findUniqueOrThrow({ where: { id }, select: { continueKeyHash: true } }))
    .continueKeyHash;

beforeEach(async () => {
  await resetDb();
});

describe("confirming that the browser kept the key", () => {
  test("only the browser that sends this response's key back is told yes", async () => {
    const { fixture, answer, canContinue } = await setup();
    const { id, cookie } = await answer();
    const earlier = await answer();
    const otherLink = await seedDistribution(fixture);

    expect(await canContinue(id, cookie)).toBe(true);
    // A browser that blocks cookies, and one that kept only an earlier response's key.
    expect(await canContinue(id)).toBe(false);
    expect(await canContinue(id, earlier.cookie)).toBe(false);
    expect(await canContinue(id, `${cookie.slice(0, -1)}${cookie.endsWith("A") ? "B" : "A"}`)).toBe(false);
    const [name, key] = cookie.split("=");
    const nameOnOtherLink = name.replace(/\.[^.]+$/, `.${otherLink}`);
    expect(await canContinue(id, `${nameOnOtherLink}=${key}`, otherLink)).toBe(false);
  });

  test("a cookie that also holds the fingerprint of an email's click is confirmed all the same", async () => {
    const { answer, canContinue } = await setup();
    const { id, cookie } = await answer("q=4");
    expect(cookie.split("=")[1].split(".")).toHaveLength(3);

    expect(await canContinue(id, cookie)).toBe(true);
  });

  test("a finished response can't be continued", async () => {
    const { answer, canContinue } = await setup();
    const { id, cookie } = await answer();
    await prisma.response.update({ where: { id }, data: { finished: true }, select: { id: true } });

    expect(await canContinue(id, cookie)).toBe(false);
  });
});

describe("Restart", () => {
  test("ends the key on the server and in the browser; the response stays as it was, and the next answer is a new one", async () => {
    const { fixture, distributionId, answer, restart, comeBack, canContinue } = await setup();
    const { id, cookie } = await answer();
    const before = await stored(id);
    expect(await storedKeyHash(id)).not.toBeNull();

    const response = await restart(id, cookie);

    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(new RegExp(`^formbricks\\.in-progress\\.${distributionId}=; .*Max-Age=0`)),
    ]);
    expect(await storedKeyHash(id)).toBeNull();
    // Even a browser that kept its cookie gets nothing back.
    expect(await comeBack(cookie)).toBeNull();
    expect(await canContinue(id, cookie)).toBe(false);
    expect(await stored(id)).toEqual(before);

    const next = await answer();
    expect(next.id).not.toBe(id);
    expect(await prisma.response.count({ where: { surveyId: fixture.surveyId } })).toBe(2);
  });

  test("ends the key also when the cookie holds the fingerprint of an email's click", async () => {
    const { answer, restart, comeBack } = await setup();
    const { id, cookie } = await answer("q=4");
    expect(cookie.split("=")[1].split(".")).toHaveLength(3);

    expect((await restart(id, cookie)).status).toBe(204);

    expect(await storedKeyHash(id)).toBeNull();
    expect(await comeBack(cookie)).toBeNull();
  });

  test("a tab that shows an earlier response leaves the newer one, whose key the browser holds now", async () => {
    const { answer, restart, comeBack } = await setup();
    const earlier = await answer();
    const newer = await answer();

    const response = await restart(earlier.id, newer.cookie);

    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect((await comeBack(newer.cookie))?.id).toBe(newer.id);
  });

  test("another website can't restart with a visitor's cookie", async () => {
    const { answer, restart, comeBack } = await setup();
    const { id, cookie } = await answer();

    const response = await restart(id, cookie, { site: CROSS_SITE });

    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect((await comeBack(cookie))?.id).toBe(id);
  });

  test("without a key, with a wrong one or with another link's, it answers alike and ends nothing", async () => {
    const { fixture, answer, restart, comeBack } = await setup();
    const { id, cookie } = await answer();
    const otherLink = await seedDistribution(fixture);
    const [name, key] = cookie.split("=");

    expect((await restart(id)).status).toBe(204);
    expect((await restart(id, `${name}=garbage`)).status).toBe(204);
    expect((await restart(id, `${cookie.slice(0, -1)}${cookie.endsWith("A") ? "B" : "A"}`)).status).toBe(204);
    const nameOnOtherLink = name.replace(/\.[^.]+$/, `.${otherLink}`);
    expect((await restart(id, `${nameOnOtherLink}=${key}`, { link: otherLink })).status).toBe(204);

    expect((await comeBack(cookie))?.id).toBe(id);
  });
});
