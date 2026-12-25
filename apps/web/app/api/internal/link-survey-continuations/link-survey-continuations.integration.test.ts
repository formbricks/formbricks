import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { TFinishLater } from "@formbricks/types/surveys/finish-later";
import { putResponseHandler } from "@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/put-response-handler";
import { POST as postV1 } from "@/app/api/v1/client/[workspaceId]/responses/route";
import { POST as postV2 } from "@/app/api/v2/client/[workspaceId]/responses/route";
import { sendToPipeline } from "@/app/lib/pipelines";
import { getSurveyLinkId, seedDistribution, setDistributionStatus } from "@/integration/distribution-fixture";
import { resetDb } from "@/integration/reset-db";
import {
  INVITE_FIXTURE_QUESTIONS as Q,
  type TInviteFixture,
  seedEndingQuota,
  seedInvite,
  seedInviteSurvey,
} from "@/integration/survey-invite-fixture";
import { createTokenForLinkSurvey } from "@/lib/jwt";
import { deleteResponse, updateResponse } from "@/lib/response/service";
import * as continueKey from "@/modules/finish-later/lib/continue-key";
import { createLinkSurveyPinToken } from "@/modules/survey/link/lib/pin-token";
import { POST as postContinue } from "./route";

/**
 * Finishing a survey link later in the same browser (ADR 0119, 0120) against real Postgres: which save gives
 * the browser a key, which key gets the earlier answers back, and how the time runs. `TBrowser` keeps
 * cookies as a browser on the survey's own page does; only the pipeline is stubbed.
 */

vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: vi.fn(() => Promise.resolve()) }));
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
// A duplicate is told by its contact, which needs the contacts feature.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: () => Promise.resolve(true),
}));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };
const CROSS_SITE = { "sec-fetch-site": "cross-site", origin: "https://other.example" };

type TContinueBody = {
  data?: {
    continuedResponse: { id: string; data: Record<string, unknown>; language: string | null } | null;
    embeddedData: Record<string, unknown>;
    applyLinkAnswers: boolean;
  };
};

const createBrowser = (requestHeaders: Record<string, string> = SAME_ORIGIN) => {
  const jar = new Map<string, string>();
  const headers = () => ({
    "content-type": "application/json",
    ...requestHeaders,
    ...(jar.size > 0 && { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") }),
  });
  const keep = (response: Response): string[] => {
    const setCookies = response.headers.getSetCookie();
    for (const setCookie of setCookies) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(setCookie) ?? [];
      if (/max-age=0/i.test(setCookie)) jar.delete(name);
      else jar.set(name, value);
    }
    return setCookies;
  };
  const read = async (response: Response) => ({
    status: response.status,
    setCookies: keep(response),
    text: await response.clone().text(),
    body: (await response.json()) as unknown,
  });
  const create =
    (version: "v1" | "v2") =>
    async (fixture: TInviteFixture, body: Record<string, unknown> = {}) => {
      const result = await read(
        await (version === "v1" ? postV1 : postV2)(
          new NextRequest(`http://localhost/api/${version}/client/${fixture.workspaceId}/responses`, {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({
              surveyId: fixture.surveyId,
              finished: false,
              data: { [Q.rating]: "Fine" },
              requestContinueKey: true,
              ...body,
            }),
          }),
          { params: Promise.resolve({ workspaceId: fixture.workspaceId }) }
        )
      );
      return { ...result, body: result.body as { data: { id: string } } };
    };
  return {
    jar,
    answer: create("v2"),
    answerV1: create("v1"),
    save: async (fixture: TInviteFixture, responseId: string, body: Record<string, unknown>) => {
      const { response } = await putResponseHandler({
        req: new NextRequest(
          `http://localhost/api/v1/client/${fixture.workspaceId}/responses/${responseId}`,
          { method: "PUT", headers: headers(), body: JSON.stringify(body) }
        ),
        props: { params: Promise.resolve({ workspaceId: fixture.workspaceId, responseId }) },
      });
      return read(response);
    },
    comeBack: async (fixture: TInviteFixture, distributionId: string, body: Record<string, unknown> = {}) => {
      const result = await read(
        await postContinue(
          new NextRequest("http://localhost/api/internal/link-survey-continuations", {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({ surveyId: fixture.surveyId, distributionId, ...body }),
          }),
          { params: Promise.resolve({}) }
        )
      );
      return { ...result, body: result.body as TContinueBody };
    },
  };
};

const NOTHING = { continuedResponse: null, embeddedData: {}, applyLinkAnswers: false };

const setFinishLater = (id: string, finishLater: TFinishLater) =>
  prisma.distribution.update({ where: { id }, data: { finishLater } });

const leftFor = (responseId: string, ms: number) =>
  prisma.response.update({
    where: { id: responseId },
    data: { lastAnsweredAt: new Date(Date.now() - ms) },
    select: { id: true },
  });

const storedState = (id: string) =>
  prisma.response.findUniqueOrThrow({
    where: { id },
    select: { continueKeyHash: true, lastAnsweredAt: true, finished: true },
  });

const maxAgeOf = (setCookie: string | undefined) => Number(/Max-Age=(\d+)/.exec(setCookie ?? "")?.[1]);

const setup = async (link: Parameters<typeof seedDistribution>[1] = {}) => {
  const fixture = await seedInviteSurvey();
  const distributionId = await seedDistribution(fixture, link);
  return { fixture, distributionId, browser: createBrowser() };
};

beforeEach(async () => {
  await resetDb();
  vi.restoreAllMocks();
  vi.mocked(sendToPipeline).mockClear();
});

describe("coming back in the same browser", () => {
  test("returns the earlier answers, the language and the hidden fields the survey reads, no others", async () => {
    const { fixture, distributionId, browser } = await setup();
    const { id } = (
      await browser.answer(fixture, {
        distributionId,
        language: "de",
        ttc: { [Q.rating]: 1200 },
        data: { [Q.rating]: "Fine", agent: "Kim", order: "A-1001", mailTo: "kim@example.com" },
      })
    ).body.data;

    const { status, body } = await browser.comeBack(fixture, distributionId);

    expect(status).toBe(200);
    expect(body.data).toEqual({
      continuedResponse: { id, data: { [Q.rating]: "Fine" }, ttc: { [Q.rating]: 1200 }, language: "de-DE" },
      embeddedData: { agent: "Kim", order: "A-1001" },
      applyLinkAnswers: false,
    });
  });

  test("works through the v1 create too, and another browser gets nothing", async () => {
    const { fixture, distributionId, browser } = await setup();
    const { id } = (await browser.answerV1(fixture, { distributionId })).body.data;

    expect((await browser.comeBack(fixture, distributionId)).body.data?.continuedResponse?.id).toBe(id);
    expect((await createBrowser().comeBack(fixture, distributionId)).body.data).toEqual(NOTHING);
  });

  test("a link that was paused, and a survey that was closed, continue once they are open again", async () => {
    const { fixture, distributionId, browser } = await setup();
    const { id } = (await browser.answer(fixture, { distributionId })).body.data;

    await setDistributionStatus(distributionId, "paused");
    expect((await browser.comeBack(fixture, distributionId)).status).toBe(404);
    await setDistributionStatus(distributionId, "active");
    await prisma.survey.update({ where: { id: fixture.surveyId }, data: { status: "completed" } });
    expect((await browser.comeBack(fixture, distributionId)).status).toBe(404);
    await prisma.survey.update({ where: { id: fixture.surveyId }, data: { status: "inProgress" } });

    expect((await browser.comeBack(fixture, distributionId)).body.data?.continuedResponse?.id).toBe(id);
  });
});

describe("what starts empty", () => {
  test("a finished, too old, switched off, wrong or foreign key all get the same answer", async () => {
    const { fixture, distributionId, browser } = await setup();
    const { id } = (await browser.answer(fixture, { distributionId })).body.data;
    const other = await seedDistribution(fixture);
    const [[name, key]] = [...browser.jar];
    const otherName = name.replace(distributionId, other);

    const comeBackWith = async (cookieName: string, value: string, link = distributionId) => {
      const visitor = createBrowser();
      visitor.jar.set(cookieName, value);
      const { status, text, setCookies } = await visitor.comeBack(fixture, link);
      const answer = JSON.parse(text) as { data: unknown };
      return { status, data: answer.data, setCookies: setCookies.map((c) => c.replace(link, "<link>")) };
    };
    const noAnswer = {
      status: 200,
      data: NOTHING,
      setCookies: [expect.stringMatching(/^formbricks\.in-progress\.<link>=; .*Max-Age=0/) as string],
    };

    // The key itself works, so each refusal below is its own.
    expect((await comeBackWith(name, key)).data).not.toEqual(NOTHING);
    const lastCharacter = key.endsWith("A") ? "B" : "A";
    expect(await comeBackWith(name, `${key.slice(0, -1)}${lastCharacter}`)).toEqual(noAnswer);
    expect(await comeBackWith(name, "garbage")).toEqual(noAnswer);
    expect(await comeBackWith(name, key.replace(id, "clunknown0000000000000001"))).toEqual(noAnswer);
    expect(await comeBackWith(otherName, key, other)).toEqual(noAnswer);

    await setFinishLater(distributionId, { enabled: false, duration: "1w" });
    expect(await comeBackWith(name, key)).toEqual(noAnswer);
    await setFinishLater(distributionId, { enabled: true, duration: "1w" });

    await leftFor(id, 7 * DAY + 1000);
    expect(await comeBackWith(name, key)).toEqual(noAnswer);
    await leftFor(id, 0);

    await prisma.response.update({ where: { id }, data: { finished: true }, select: { id: true } });
    expect(await comeBackWith(name, key)).toEqual(noAnswer);
  });

  test("a response the creator deleted: the next visit is empty and starts a new response", async () => {
    const { fixture, distributionId, browser } = await setup();
    const { id } = (await browser.answer(fixture, { distributionId })).body.data;

    await deleteResponse(id);

    expect((await browser.comeBack(fixture, distributionId)).body.data).toEqual(NOTHING);
    expect(browser.jar.size).toBe(0);
    expect((await browser.answer(fixture, { distributionId })).body.data.id).not.toBe(id);
  });

  test("a response the browser has only the ID of, saved again, never gives a key", async () => {
    const { fixture, distributionId, browser } = await setup();
    const { id } = (await browser.answer(fixture, { distributionId })).body.data;

    const stranger = createBrowser();
    const saved = await stranger.save(fixture, id, { finished: false, data: { [Q.comment]: "x" } });

    expect(saved.status).toBe(200);
    expect(saved.setCookies).toEqual([]);
    expect((await stranger.comeBack(fixture, distributionId)).body.data).toEqual(NOTHING);
  });
});

/** `linkAnswers` is what the link itself brought. A reload brings the same again; a click in the email others. */
describe("another click in the same email", () => {
  const appliesOnReturn = async (
    { fixture, distributionId, browser }: Awaited<ReturnType<typeof setup>>,
    linkAnswers?: string
  ) => {
    const { continuedResponse, applyLinkAnswers } =
      (await browser.comeBack(fixture, distributionId, { linkAnswers })).body.data ?? {};
    expect(continuedResponse).not.toBeNull();
    return applyLinkAnswers;
  };

  test.each(["answer", "answerV1"] as const)(
    "applies only answers other than the last applied, also when anonymized (%s)",
    async (create) => {
      const context = await setup();
      const { fixture, distributionId, browser } = context;
      await prisma.survey.update({
        where: { id: fixture.surveyId },
        data: { isAnonymizeResponsesEnabled: true },
      });
      const { id } = (await browser[create](fixture, { distributionId, linkAnswers: "q=4" })).body.data;

      expect(await appliesOnReturn(context, "q=4")).toBe(false);
      expect(await appliesOnReturn(context, "q=2")).toBe(true);
      // Not stored yet, so the next visit still has it to apply.
      expect(await appliesOnReturn(context, "q=2")).toBe(true);
      expect(await appliesOnReturn(context)).toBe(false);

      await browser.save(fixture, id, {
        finished: false,
        data: { [Q.rating]: "Bad" },
        linkAnswers: "q=2",
      });
      // An answer changed in the survey, then a reload of the second click's page.
      await browser.save(fixture, id, { finished: false, data: { [Q.rating]: "Fine" } });

      expect(await appliesOnReturn(context, "q=2")).toBe(false);
      expect(await appliesOnReturn(context, "q=4")).toBe(true);
    }
  );

  test("a response started without a link's answers takes the first click's, and its key works as before", async () => {
    const context = await setup();
    await context.browser.answer(context.fixture, { distributionId: context.distributionId });
    expect([...context.browser.jar.values()][0].split(".")).toHaveLength(2);

    expect(await appliesOnReturn(context)).toBe(false);
    expect(await appliesOnReturn(context, "q=2")).toBe(true);
  });

  test("the cookie doesn't tell the answer: the same click differs per response, and the plain hash isn't in it", async () => {
    const { fixture, distributionId } = await setup();
    const fingerprints: string[] = [];
    for (const browser of [createBrowser(), createBrowser()]) {
      await browser.answer(fixture, { distributionId, linkAnswers: "q=4" });
      const cookie = [...browser.jar.values()][0];
      const [, secret, fingerprint] = cookie.split(".");
      fingerprints.push(fingerprint);
      for (const guess of ["q=4", `${secret}q=4`, `${cookie.split(".").slice(0, 2).join(".")}:q=4`]) {
        for (const encoding of ["hex", "base64url"] as const) {
          expect(fingerprint).not.toBe(createHash("sha256").update(guess).digest(encoding));
        }
      }
    }
    expect(fingerprints[0]).toMatch(/^[\w-]{43}$/);
    expect(fingerprints[0]).not.toBe(fingerprints[1]);
  });

  test("nothing to continue never says to apply", async () => {
    const { fixture, distributionId, browser } = await setup();
    expect((await browser.comeBack(fixture, distributionId, { linkAnswers: "q=4" })).body.data).toEqual(
      NOTHING
    );
  });
});

describe("the PIN and the verified email come first", () => {
  test("without the link's own PIN pass nothing is said about the response", async () => {
    const { fixture, distributionId, browser } = await setup({ pin: "1234" });
    const pinAuthToken = createLinkSurveyPinToken(fixture.surveyId, distributionId);
    const otherPinToken = createLinkSurveyPinToken(fixture.surveyId, await getSurveyLinkId(fixture.surveyId));
    await browser.answer(fixture, { distributionId, pinAuthToken });

    const withoutKey = await createBrowser().comeBack(fixture, distributionId);
    for (const body of [{}, { pinAuthToken: otherPinToken }]) {
      const refused = await browser.comeBack(fixture, distributionId, body);
      expect(refused.status).toBe(403);
      expect(refused.setCookies).toEqual([]);
      expect(refused.text).not.toContain("Fine");
    }
    expect(withoutKey.status).toBe(403);
    expect(
      (await browser.comeBack(fixture, distributionId, { pinAuthToken })).body.data?.continuedResponse
    ).toMatchObject({ data: { [Q.rating]: "Fine" } });
  });

  test("without the verified email's token nothing is returned either", async () => {
    const { fixture, distributionId, browser } = await setup({ isVerifyEmailEnabled: true });
    const verifyToken = createTokenForLinkSurvey(fixture.surveyId, "kim@example.com", distributionId);
    const created = await browser.answer(fixture, {
      distributionId,
      meta: { url: `http://localhost/s/${distributionId}?verify=${verifyToken}` },
    });
    expect(created.status).toBe(200);

    expect((await browser.comeBack(fixture, distributionId)).status).toBe(403);
    expect((await browser.comeBack(fixture, distributionId, { verifyToken: "nope" })).status).toBe(403);
    expect(
      (await browser.comeBack(fixture, distributionId, { verifyToken })).body.data?.continuedResponse
    ).not.toBeNull();
  });

  test("someone who verified another email gets the plain answer, also when responses are anonymized", async () => {
    const { fixture, distributionId, browser } = await setup({ isVerifyEmailEnabled: true });
    await prisma.survey.update({
      where: { id: fixture.surveyId },
      data: { isAnonymizeResponsesEnabled: true },
    });
    const tokenOf = (email: string) => createTokenForLinkSurvey(fixture.surveyId, email, distributionId);
    const { id } = (
      await browser.answer(fixture, {
        distributionId,
        meta: { url: `http://localhost/s/${distributionId}?verify=${tokenOf("kim@example.com")}` },
      })
    ).body.data;

    // Another token of the same person, as after a second verification.
    const own = await browser.comeBack(fixture, distributionId, { verifyToken: tokenOf("kim@example.com") });
    expect(own.body.data?.continuedResponse?.id).toBe(id);

    const other = await browser.comeBack(fixture, distributionId, {
      verifyToken: tokenOf("lee@example.com"),
    });
    expect(other.status).toBe(200);
    expect(other.body.data).toEqual(NOTHING);
    expect(other.text).not.toContain("kim@example.com");
    expect(browser.jar.size).toBe(0);
  });

  test("a response from before the link asked for an email is nobody's, so nothing continues", async () => {
    const { fixture, distributionId, browser } = await setup();
    await browser.answer(fixture, { distributionId });
    await prisma.distribution.update({
      where: { id: distributionId },
      data: { isVerifyEmailEnabled: true },
      select: { id: true },
    });

    const verifyToken = createTokenForLinkSurvey(fixture.surveyId, "kim@example.com", distributionId);
    expect((await browser.comeBack(fixture, distributionId, { verifyToken })).body.data).toEqual(NOTHING);
  });
});

describe("which save gives a key", () => {
  test("an unfinished create does, as a cookie scripts can't read that ends with the time", async () => {
    const { fixture, distributionId, browser } = await setup();

    const created = await browser.answer(fixture, { distributionId });

    expect(created.setCookies).toHaveLength(1);
    const [setCookie] = created.setCookies;
    expect(setCookie).toMatch(new RegExp(`^formbricks\\.in-progress\\.${distributionId}=`));
    expect(setCookie).toContain("; HttpOnly");
    expect(setCookie).toContain("; SameSite=Lax");
    expect(setCookie).not.toContain("Secure");
    expect(maxAgeOf(setCookie)).toBeGreaterThan((7 * DAY) / 1000 - 60);
    expect(maxAgeOf(setCookie)).toBeLessThanOrEqual((7 * DAY) / 1000);
    // The server keeps the hash only, and the answer's body never carries the key.
    const [secret] = [...browser.jar.values()][0].split(".").slice(-1);
    const { continueKeyHash } = await storedState(created.body.data.id);
    expect(continueKeyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(continueKeyHash).not.toContain(secret);
    expect(created.text).not.toContain(secret);
  });

  test("over HTTPS the cookie also works inside another website", async () => {
    const { fixture, distributionId } = await setup();
    const browser = createBrowser({ ...SAME_ORIGIN, "x-forwarded-proto": "https" });

    const [setCookie] = (await browser.answer(fixture, { distributionId })).setCookies;

    expect(setCookie).toMatch(/; HttpOnly; Secure; SameSite=None; Partitioned$/);
    // The browser takes a cookie with this prefix only from this very host, never from a sibling subdomain.
    expect(setCookie).toMatch(new RegExp(`^__Host-formbricks\\.in-progress\\.${distributionId}=`));
    expect(setCookie).toContain("; Path=/;");
    expect(setCookie).not.toMatch(/domain/i);
    expect((await browser.comeBack(fixture, distributionId)).body.data?.continuedResponse).not.toBeNull();
  });

  test("over HTTPS a key under the plain name, which another subdomain can set, counts for nothing", async () => {
    const { fixture, distributionId } = await setup();
    const attacker = createBrowser();
    await attacker.answer(fixture, { distributionId });
    const victim = createBrowser({ ...SAME_ORIGIN, "x-forwarded-proto": "https" });
    for (const [name, value] of attacker.jar) victim.jar.set(name, value);

    expect((await victim.comeBack(fixture, distributionId)).body.data).toEqual(NOTHING);
  });

  test("'when the browser closes' sets a session cookie", async () => {
    const { fixture, distributionId, browser } = await setup();
    await setFinishLater(distributionId, { enabled: true, duration: "browserClose" });

    const [setCookie] = (await browser.answer(fixture, { distributionId })).setCookies;

    expect(setCookie).not.toMatch(/Max-Age|Expires/);
  });

  test("a finished save, a duplicate, a quota that ends the survey, a page that didn't ask, an invite and a switched-off link don't", async () => {
    const { fixture, distributionId, browser } = await setup();
    await seedEndingQuota(fixture);
    const { contactDirectoryId } = await prisma.workspace.findUniqueOrThrow({
      where: { id: fixture.workspaceId },
      select: { contactDirectoryId: true },
    });
    const { id: contactId } = await prisma.contact.create({
      data: { workspaceId: fixture.workspaceId, directoryId: contactDirectoryId ?? "" },
      select: { id: true },
    });
    const finished = await browser.answer(fixture, { distributionId, finished: true, contactId });
    const folded = await browser.answer(fixture, { distributionId, finished: true, contactId });
    expect(folded.body.data.id).toBe(finished.body.data.id);
    const endedByQuota = await browser.answer(fixture, {
      distributionId,
      data: { [Q.rating]: "Fine", segment: "vip" },
    });
    expect(await storedState(endedByQuota.body.data.id)).toMatchObject({ finished: true });
    // An offline-support link, and every page from before this, ask for none.
    const notAsked = await browser.answer(fixture, { distributionId, requestContinueKey: undefined });
    const invite = await seedInvite(fixture);
    const invited = await browser.answer(fixture, { inviteToken: invite.token });
    await setFinishLater(distributionId, { enabled: false, duration: "1w" });
    const switchedOff = await browser.answer(fixture, { distributionId });

    for (const created of [finished, folded, endedByQuota, notAsked, invited, switchedOff]) {
      expect(created.status).toBe(200);
      expect(created.setCookies).toEqual([]);
      expect((await storedState(created.body.data.id)).continueKeyHash).toBeNull();
    }
  });

  test("an app survey gets none", async () => {
    const { fixture, browser } = await setup();
    await prisma.survey.update({ where: { id: fixture.surveyId }, data: { type: "app" } });

    const created = await browser.answer(fixture);

    expect(created.status).toBe(200);
    expect(created.setCookies).toEqual([]);
    expect((await storedState(created.body.data.id)).continueKeyHash).toBeNull();
  });
});

describe("requests from another origin", () => {
  test("save the answer without setting a cookie, and get no earlier answers", async () => {
    const { fixture, distributionId, browser } = await setup();
    const otherSite = createBrowser(CROSS_SITE);

    const created = await otherSite.answer(fixture, { distributionId });
    expect(created.status).toBe(200);
    expect(created.setCookies).toEqual([]);

    // Someone's cookie on a request another site triggers.
    const { id } = (await browser.answer(fixture, { distributionId })).body.data;
    for (const [name, value] of browser.jar) otherSite.jar.set(name, value);
    const saved = await otherSite.save(fixture, id, { finished: false, data: { [Q.comment]: "x" } });
    expect(saved.status).toBe(200);
    expect(saved.setCookies).toEqual([]);
    const refused = await otherSite.comeBack(fixture, distributionId);
    expect(refused.status).toBe(403);
    expect(refused.text).not.toContain("Fine");
  });
});

describe("how the time runs", () => {
  test("each of the respondent's saves starts it again; opening the survey and a teammate's edit don't", async () => {
    const { fixture, distributionId, browser } = await setup();
    const { id } = (await browser.answer(fixture, { distributionId })).body.data;
    await leftFor(id, 6 * DAY);
    const left = (await storedState(id)).lastAnsweredAt;

    const opened = await browser.comeBack(fixture, distributionId);
    await updateResponse(id, { finished: false, data: { [Q.rating]: "Edited" } });

    expect((await storedState(id)).lastAnsweredAt).toEqual(left);
    expect(maxAgeOf(opened.setCookies[0])).toBeLessThanOrEqual(DAY / 1000);

    const saved = await browser.save(fixture, id, { finished: false, data: { [Q.comment]: "x" } });

    expect((await storedState(id)).lastAnsweredAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(maxAgeOf(saved.setCookies[0])).toBeGreaterThan((7 * DAY) / 1000 - 60);
  });

  test.each([
    ["browserClose", DAY],
    ["24h", DAY],
    ["1w", 7 * DAY],
    ["1m", 30 * DAY],
  ] as const)("%s ends at its time, and the setting of that moment counts", async (duration, length) => {
    const { fixture, distributionId, browser } = await setup();
    const { id } = (await browser.answer(fixture, { distributionId })).body.data;
    await setFinishLater(distributionId, { enabled: true, duration });
    const jar = new Map(browser.jar);

    await leftFor(id, length - 60_000);
    expect((await browser.comeBack(fixture, distributionId)).body.data?.continuedResponse?.id).toBe(id);
    await leftFor(id, length + 1000);
    for (const [name, value] of jar) browser.jar.set(name, value);
    expect((await browser.comeBack(fixture, distributionId)).body.data).toEqual(NOTHING);
  });

  test("finishing, also through a quota, removes the key in the browser and on the server", async () => {
    const { fixture, distributionId } = await setup();
    await seedEndingQuota(fixture);

    for (const lastSave of [
      { finished: true, data: { [Q.comment]: "done" } },
      { finished: false, data: { segment: "vip" } },
    ]) {
      const browser = createBrowser();
      const { id } = (await browser.answer(fixture, { distributionId })).body.data;
      expect(browser.jar.size).toBe(1);

      await browser.save(fixture, id, lastSave);

      expect(browser.jar.size).toBe(0);
      expect(await storedState(id)).toMatchObject({ finished: true, continueKeyHash: null });
    }
  });
});

test("a save that is stored answers as usual when renewing its key fails", async () => {
  const errors = vi.spyOn(logger, "error").mockImplementation(() => undefined);
  const { fixture, distributionId, browser } = await setup();
  const { id } = (await browser.answer(fixture, { distributionId })).body.data;
  const key = [...browser.jar.values()][0];
  vi.spyOn(continueKey, "findResponseByContinueKey").mockRejectedValueOnce(new Error(`lost ${key}`));

  const saved = await browser.save(fixture, id, { finished: false, data: { [Q.comment]: "x" } });

  expect(saved.status).toBe(200);
  expect(saved.setCookies).toEqual([]);
  expect((await prisma.response.findUniqueOrThrow({ where: { id } })).data).toMatchObject({
    [Q.comment]: "x",
  });
  expect(errors).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(errors.mock.calls)).not.toContain(key);
});

test("neither the key, its hash, the link's answers nor the time reaches the pipeline or a log", async () => {
  const lines: unknown[] = [];
  for (const level of ["debug", "info", "warn", "error"] as const) {
    vi.spyOn(logger, level).mockImplementation((...line: unknown[]) => void lines.push(line));
  }
  const { fixture, distributionId, browser } = await setup();
  const { id } = (await browser.answer(fixture, { distributionId, linkAnswers: "from-link=4" })).body.data;
  const key = [...browser.jar.values()][0];
  const [, secret, fingerprint] = key.split(".");
  const { continueKeyHash } = await storedState(id);
  await browser.save(fixture, id, {
    finished: false,
    data: { [Q.comment]: "x" },
    linkAnswers: "from-link=2",
  });
  await browser.comeBack(fixture, distributionId);
  browser.jar.set([...browser.jar.keys()][0], `${key}x`);
  await browser.comeBack(fixture, distributionId);

  expect(sendToPipeline).toHaveBeenCalledTimes(2);
  const out = JSON.stringify([vi.mocked(sendToPipeline).mock.calls, lines]);
  for (const hidden of [
    secret,
    fingerprint,
    "from-link",
    String(continueKeyHash),
    "continueKeyHash",
    "lastAnsweredAt",
  ]) {
    expect(out).not.toContain(hidden);
  }
});
