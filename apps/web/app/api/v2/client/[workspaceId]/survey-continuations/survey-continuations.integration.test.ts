import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TFinishLater } from "@formbricks/types/surveys/finish-later";
import { POST as postV1 } from "@/app/api/v1/client/[workspaceId]/responses/route";
import { POST as postV2 } from "@/app/api/v2/client/[workspaceId]/responses/route";
import { sendToPipeline } from "@/app/lib/pipelines";
import { resetDb } from "@/integration/reset-db";
import {
  INVITE_FIXTURE_QUESTIONS as Q,
  type TInviteFixture,
  seedEndingQuota,
  seedInviteSurvey,
} from "@/integration/survey-invite-fixture";
import { updateResponse } from "@/lib/response/service";
import { POST as postRestart } from "../survey-restarts/route";
import { OPTIONS, POST } from "./route";

/**
 * Finishing a Website & App survey later in the same browser (ADR 0120, 0124) against real Postgres: which
 * save gives the web script a key, and which key gets the earlier answers back. Only the pipeline is stubbed.
 */

vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: vi.fn(() => Promise.resolve()) }));
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ON: TFinishLater = { enabled: true, duration: "1w" };
const NOTHING = { continuedResponse: null, embeddedData: {} };
const SITE = { "content-type": "application/json", origin: "https://shop.example" };

type TCreated = { data: { id: string; continueKey?: string; quotaFull: boolean } };

const seedWebsiteSurvey = async (finishLater: TFinishLater | null = ON): Promise<TInviteFixture> => {
  const fixture = await seedInviteSurvey();
  await prisma.survey.update({
    where: { id: fixture.surveyId },
    data: { type: "app", ...(finishLater && { finishLater }) },
  });
  return fixture;
};

const create = async (
  { workspaceId, surveyId }: TInviteFixture,
  body: Record<string, unknown> = {},
  version: "v1" | "v2" = "v2"
) => {
  const response = await (version === "v1" ? postV1 : postV2)(
    new NextRequest(`http://localhost/api/${version}/client/${workspaceId}/responses`, {
      method: "POST",
      headers: SITE,
      body: JSON.stringify({
        surveyId,
        finished: false,
        data: { [Q.rating]: "Fine" },
        requestContinueKey: true,
        ...body,
      }),
    }),
    { params: Promise.resolve({ workspaceId }) }
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as TCreated).data;
};

const post = async (workspaceId: string, body: unknown, route = POST, path = "survey-continuations") => {
  const response = await route(
    new NextRequest(`http://localhost/api/v2/client/${workspaceId}/${path}`, {
      method: "POST",
      headers: SITE,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ workspaceId }) }
  );
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return { status: response.status, body: (await response.json()) as { data?: unknown } };
};

const comeBack = (
  { workspaceId, surveyId }: Pick<TInviteFixture, "workspaceId" | "surveyId">,
  key: string | undefined
) => post(workspaceId, { surveyId, key });

const restart = ({ workspaceId, surveyId }: Pick<TInviteFixture, "workspaceId" | "surveyId">, key: string) =>
  post(workspaceId, { surveyId, key }, postRestart, "survey-restarts");

/** A key the browser was given for an unfinished response. */
const answerFirst = async (fixture: TInviteFixture, body: Record<string, unknown> = {}) => {
  const { id, continueKey } = await create(fixture, body);
  if (!continueKey) throw new Error("The save gave no key");
  return { id, continueKey };
};

/** The whole row, with the two columns every other read leaves out. */
const readStored = (id: string) =>
  prisma.response.findUniqueOrThrow({
    where: { id },
    omit: { continueKeyHash: false, lastAnsweredAt: false },
  });

const leftFor = (id: string, ms: number) =>
  prisma.response.update({
    where: { id },
    data: { lastAnsweredAt: new Date(Date.now() - ms) },
    select: { id: true },
  });

const setSurvey = (id: string, data: Parameters<typeof prisma.survey.update>[0]["data"]) =>
  prisma.survey.update({ where: { id }, data, select: { id: true } });

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
});

describe("the key on the save that creates the response", () => {
  test("is in the answer, and only its hash is stored", async () => {
    const fixture = await seedWebsiteSurvey();

    const { id, continueKey } = await answerFirst(fixture);

    expect(continueKey).toMatch(new RegExp(`^${id}\\.[\\w-]{43}$`));
    const stored = await readStored(id);
    expect(stored.continueKeyHash).toMatch(/^[0-9a-f]{64}$/);
    const secret = continueKey.split(".")[1];
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(JSON.stringify(vi.mocked(sendToPipeline).mock.calls)).not.toContain(secret);
  });

  test.each([
    ["the script didn't ask for one", ON, { requestContinueKey: undefined }],
    ["the setting is off", { enabled: false, duration: "1w" } as const, {}],
    ["the setting was never set", null, {}],
    ["the save finishes the response", ON, { finished: true }],
  ])("is left out when %s", async (_reason, finishLater, body) => {
    const fixture = await seedWebsiteSurvey(finishLater);

    const created = await create(fixture, body);

    expect(created).not.toHaveProperty("continueKey");
    const stored = await readStored(created.id);
    expect(stored.continueKeyHash).toBeNull();
  });

  test("is left out when a quota ended the survey on that save", async () => {
    const fixture = await seedWebsiteSurvey();
    await seedEndingQuota(fixture);

    const created = await create(fixture, { data: { [Q.rating]: "Fine", segment: "vip" } });

    expect(created.quotaFull).toBe(true);
    expect(created).not.toHaveProperty("continueKey");
  });

  test("is left out of a link survey's answer, which uses the cookie", async () => {
    const fixture = await seedInviteSurvey();
    await setSurvey(fixture.surveyId, { finishLater: ON });

    expect(await create(fixture)).not.toHaveProperty("continueKey");
  });

  test("is not given by the v1 call the mobile SDKs and the old script use", async () => {
    const fixture = await seedWebsiteSurvey();

    expect(await create(fixture, {}, "v1")).not.toHaveProperty("continueKey");
  });
});

describe("coming back with the key", () => {
  test("hands back the earlier answers, the language and the browser's Embedded Data", async () => {
    const fixture = await seedWebsiteSurvey();
    const { id, continueKey } = await answerFirst(fixture, {
      language: "de-DE",
      data: { [Q.rating]: "Fine", agent: "Kim", mailTo: "kim@example.com" },
    });

    const { status, body } = await comeBack(fixture, continueKey);

    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      continuedResponse: { id, data: { [Q.rating]: "Fine" }, language: "de-DE" },
      embeddedData: { agent: "Kim" },
    });
    expect(JSON.stringify(body)).not.toContain("kim@example.com");
  });

  test("works with the workspace's legacy environment ID", async () => {
    const fixture = await seedWebsiteSurvey();
    const legacyEnvironmentId = "clegacyenvironment0000001";
    await prisma.workspace.update({ where: { id: fixture.workspaceId }, data: { legacyEnvironmentId } });
    const { id, continueKey } = await answerFirst(fixture);

    const { body } = await comeBack({ ...fixture, workspaceId: legacyEnvironmentId }, continueKey);

    expect(body.data).toMatchObject({ continuedResponse: { id } });
  });

  test("follows the time the survey has now, counted from the last answer", async () => {
    const fixture = await seedWebsiteSurvey();
    const { id, continueKey } = await answerFirst(fixture);
    await leftFor(id, 7 * DAY - HOUR);
    expect((await comeBack(fixture, continueKey)).body.data).toMatchObject({ continuedResponse: { id } });

    await setSurvey(fixture.surveyId, { finishLater: { enabled: true, duration: "24h" } });
    expect((await comeBack(fixture, continueKey)).body.data).toEqual(NOTHING);
  });

  test("gives one plain answer for every reason not to continue", async () => {
    const fixture = await seedWebsiteSurvey();
    const other = await seedWebsiteSurvey();
    const { id, continueKey } = await answerFirst(fixture);
    const wrongSecret = `${id}.${"A".repeat(43)}`;
    const othersKey = (await answerFirst(other)).continueKey;

    const plain = { status: 200, body: { data: NOTHING } };
    expect(await comeBack(fixture, "not a key")).toEqual(plain);
    expect(await comeBack(fixture, `cmunknownresponse00000000.${"A".repeat(43)}`)).toEqual(plain);
    expect(await comeBack(fixture, wrongSecret)).toEqual(plain);
    expect(await comeBack(fixture, othersKey)).toEqual(plain);
    expect(await comeBack(other, continueKey)).toEqual(plain);

    await leftFor(id, 7 * DAY + HOUR);
    expect(await comeBack(fixture, continueKey)).toEqual(plain);

    await leftFor(id, 0);
    await setSurvey(fixture.surveyId, { finishLater: { enabled: false, duration: "1w" } });
    expect(await comeBack(fixture, continueKey)).toEqual(plain);

    await setSurvey(fixture.surveyId, { finishLater: ON });
    expect((await comeBack(fixture, continueKey)).body.data).toMatchObject({ continuedResponse: { id } });
    await updateResponse(id, { finished: true, data: {} });
    expect(await comeBack(fixture, continueKey)).toEqual(plain);
  });

  test.each([
    ["paused", { status: "paused" }],
    ["archived", { archivedAt: new Date() }],
    ["a link survey", { type: "link" }],
  ] as const)("is a 404, whatever the key, while the survey is %s", async (_state, data) => {
    const fixture = await seedWebsiteSurvey();
    const { continueKey } = await answerFirst(fixture);
    await setSurvey(fixture.surveyId, data);

    const right = await comeBack(fixture, continueKey);
    const wrong = await comeBack(fixture, "not a key");

    expect(right.status).toBe(404);
    expect(wrong).toEqual(right);
  });

  test("is a 404 through another workspace", async () => {
    const fixture = await seedWebsiteSurvey();
    const other = await seedWebsiteSurvey();
    const { continueKey } = await answerFirst(fixture);

    const { status } = await comeBack({ ...fixture, workspaceId: other.workspaceId }, continueKey);

    expect(status).toBe(404);
  });
});

describe("a mobile app, which gets the secret before its survey opens (ADR 0123)", () => {
  const getSecret = async ({ workspaceId, surveyId }: TInviteFixture, key?: string) => {
    const { status, body } = await post(workspaceId, { surveyId, key, requestSecret: true });
    expect(status).toBe(200);
    return body.data as { continuedResponse: unknown; secret?: string };
  };

  test("the secret and the response's ID continue the response, and only the hash is stored", async () => {
    const fixture = await seedWebsiteSurvey();
    const { secret, ...rest } = await getSecret(fixture);
    expect(rest).toEqual(NOTHING);
    expect(secret).toMatch(/^[\w-]{43}$/);
    expect((await getSecret(fixture)).secret).not.toBe(secret);

    const { id, continueKey } = await create(fixture, {
      requestContinueKey: undefined,
      continueSecret: secret,
    });

    expect(continueKey).toBe(`${id}.${secret}`);
    expect(JSON.stringify(await readStored(id))).not.toContain(secret);
    expect(JSON.stringify(vi.mocked(sendToPipeline).mock.calls)).not.toContain(secret);
    const continued = await getSecret(fixture, `${id}.${secret}`);
    expect(continued).toMatchObject({ continuedResponse: { id } });
    expect(continued).not.toHaveProperty("secret");
  });

  test("a key that continues nothing gets a new secret", async () => {
    const fixture = await seedWebsiteSurvey();
    const { id, continueKey } = await answerFirst(fixture);
    await leftFor(id, 8 * DAY);

    const { continuedResponse, secret } = await getSecret(fixture, continueKey);

    expect(continuedResponse).toBeNull();
    expect(secret).toHaveLength(43);
    expect(continueKey).not.toContain(secret);
  });

  test("after a Restart the next response goes on with the same secret, the old one stays closed", async () => {
    const fixture = await seedWebsiteSurvey();
    const { secret } = await getSecret(fixture);
    const first = await answerFirst(fixture, { continueSecret: secret });
    await restart(fixture, first.continueKey);
    const second = await answerFirst(fixture, { continueSecret: secret });

    expect((await comeBack(fixture, first.continueKey)).body.data).toEqual(NOTHING);
    expect((await comeBack(fixture, second.continueKey)).body.data).toMatchObject({
      continuedResponse: { id: second.id },
    });
  });

  test.each([
    ["too short", "s".repeat(42)],
    ["too long", "s".repeat(44)],
    ["not base64url", `${"s".repeat(42)}+`],
  ])("a secret that is %s is refused", async (_reason, continueSecret) => {
    const { workspaceId, surveyId } = await seedWebsiteSurvey();
    const response = await postV2(
      new NextRequest(`http://localhost/api/v2/client/${workspaceId}/responses`, {
        method: "POST",
        headers: SITE,
        body: JSON.stringify({ surveyId, finished: false, data: { [Q.rating]: "Fine" }, continueSecret }),
      }),
      { params: Promise.resolve({ workspaceId }) }
    );
    expect(response.status).toBe(400);
  });

  test("the setting being off wins over a secret", async () => {
    const fixture = await seedWebsiteSurvey({ enabled: false, duration: "1w" });
    const created = await create(fixture, { continueSecret: "s".repeat(43) });

    expect(created).not.toHaveProperty("continueKey");
    expect((await readStored(created.id)).continueKeyHash).toBeNull();
  });
});

describe("Restart", () => {
  const ANSWER = { status: 200, body: { data: {} } };

  test("ends the key, keeps the old response as it was, and the next answer makes a second one", async () => {
    const fixture = await seedWebsiteSurvey();
    const { id, continueKey } = await answerFirst(fixture);
    const before = await readStored(id);

    expect(await restart(fixture, continueKey)).toEqual(ANSWER);

    expect((await comeBack(fixture, continueKey)).body.data).toEqual(NOTHING);
    expect(await readStored(id)).toEqual({ ...before, continueKeyHash: null });
    const next = await answerFirst(fixture);
    expect(next.id).not.toBe(id);
    expect((await comeBack(fixture, next.continueKey)).body.data).toMatchObject({
      continuedResponse: { id: next.id },
    });
    // Repeated, as after an answer that got lost.
    expect(await restart(fixture, continueKey)).toEqual(ANSWER);
  });

  test("changes nothing for a wrong key, another survey or another workspace, and doesn't tell", async () => {
    const fixture = await seedWebsiteSurvey();
    const other = await seedWebsiteSurvey();
    const { id, continueKey } = await answerFirst(fixture);

    expect(await restart(fixture, "not a key")).toEqual(ANSWER);
    expect(await restart(fixture, `${id}.${"A".repeat(43)}`)).toEqual(ANSWER);
    expect(await restart(other, continueKey)).toEqual(ANSWER);
    expect(await restart({ ...fixture, workspaceId: other.workspaceId }, continueKey)).toEqual(ANSWER);

    expect((await comeBack(fixture, continueKey)).body.data).toMatchObject({ continuedResponse: { id } });
  });
});

describe("the request", () => {
  test("is refused when it is malformed or too large", async () => {
    const { workspaceId, surveyId } = await seedWebsiteSurvey();

    expect((await post(workspaceId, "{")).status).toBe(400);
    expect((await post(workspaceId, { surveyId })).status).toBe(400);
    expect((await post(workspaceId, { surveyId, requestSecret: true, extra: 1 })).status).toBe(400);
    expect((await post(workspaceId, { surveyId }, postRestart, "survey-restarts")).status).toBe(400);
    expect((await post(workspaceId, { surveyId, key: "k", extra: 1 })).status).toBe(400);
    expect((await post(workspaceId, { surveyId, key: "k".repeat(129) })).status).toBe(400);
    expect((await post("not an id!", { surveyId, key: "k" })).status).toBe(400);
    expect((await post("cmunknownworkspace0000000", { surveyId, key: "k" })).status).toBe(404);
    expect((await post(workspaceId, { surveyId, key: "k".repeat(16 * 1024) })).status).toBe(413);
  });

  test("may come from any website", () => {
    expect(OPTIONS().headers.get("access-control-allow-origin")).toBe("*");
  });
});
