import { afterEach, describe, expect, test, vi } from "vitest";
import { APP_URL, WORKSPACE_ID, makeSurvey, makeUserState, userBody } from "@/tests/fixtures";
import { type THarness, type THttpReply, createHarness, isUserRequest } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";

/** Finish later in an app, from one app start to the next, with only the messages released SDKs send. */

const HOUR_MS = 60 * 60_000;
const SECRET = "s".repeat(43);
const KEY = `response-1.${SECRET}`;
const EARLIER = {
  continuedResponse: { id: "response-1", data: { q1: "Earlier" }, ttc: {}, language: "en" },
  embeddedData: { plan: "pro", broken: { nested: true } },
};
const NOTHING = { continuedResponse: null, embeddedData: {}, secret: SECRET };
const answer = (data: unknown): THttpReply => ({ status: 200, body: JSON.stringify({ data }) });

const survey = (
  duration: string | null = "1w",
  overrides: Partial<TWorkspaceStateSurvey> = {}
): TWorkspaceStateSurvey =>
  makeSurvey({
    questions: [{ id: "q1" }],
    displayOption: "displayOnce",
    ...(duration && { finishLater: { enabled: true, duration } }),
    ...overrides,
  });

const isContinueRequest = ({ url }: { url: string }): boolean =>
  url === `${APP_URL}/api/v2/client/${WORKSPACE_ID}/survey-continuations`;

const startApp = async (
  surveys: TWorkspaceStateSurvey[],
  { saved = null, reply = answer(NOTHING) }: { saved?: string | null; reply?: THttpReply } = {}
): Promise<THarness> => {
  const harness = await createHarness();
  harness.serveTargeting({ surveys });
  harness.route(isContinueRequest, () => reply);
  harness.start({ saved });
  expect(await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL })).toMatchObject({
    ok: true,
  });
  return harness;
};

const track = (harness: THarness, hiddenFields?: Record<string, string>) =>
  harness.run("track", { code: "checkout", properties: hiddenFields && { hiddenFields } });
const savedOf = (harness: THarness): string | null => harness.messages("storage.save").at(-1)?.value ?? null;
const keyOf = (saved: string | null, surveyId = "survey-1"): string | undefined =>
  (JSON.parse(saved ?? "{}") as { user?: { continueKeys?: Record<string, { key: string }> } }).user
    ?.continueKeys?.[surveyId]?.key;
const continueBodies = (harness: THarness): unknown[] =>
  harness.requests(isContinueRequest).map(({ body }) => JSON.parse(body ?? "null") as unknown);
const lastProps = (harness: THarness) => harness.messages("survey.show").at(-1)?.props;

const report = (harness: THarness, type: string, responseId?: string): void => {
  harness.receive({ type: `survey.${type}`, id: harness.showIdOf("survey-1"), responseId });
};

/** The survey shows, gets one answer and is closed. Returns what the app stored. */
const answerAndClose = async (harness: THarness): Promise<string | null> => {
  await track(harness);
  report(harness, "displayCreated");
  report(harness, "responseCreated", "response-1");
  report(harness, "closed");
  await harness.settle();
  return savedOf(harness);
};

/** Skip the idle hours, then let a workspace refresh run key cleanup before we check storage. */
const advanceHoursWithRefresh = async (harness: THarness, hours: number): Promise<void> => {
  vi.setSystemTime(Date.now() + (hours - 1) * HOUR_MS);
  await harness.advance(HOUR_MS);
};

afterEach(() => {
  vi.useRealTimers();
});

describe("the first time", () => {
  test("the survey opens with a secret, which with the response's ID is stored as the key", async () => {
    const harness = await startApp([survey()]);
    await track(harness);

    expect(continueBodies(harness)).toEqual([{ surveyId: "survey-1", requestSecret: true }]);
    expect(lastProps(harness)).toMatchObject({ continueSecret: SECRET });
    expect(lastProps(harness)).not.toHaveProperty("continuedResponse");
    expect(keyOf(savedOf(harness))).toBeUndefined();

    report(harness, "responseCreated", "response-1");
    expect(keyOf(savedOf(harness))).toBe(KEY);
    // Neither the app's events nor its log ever get it.
    const shared = [...harness.messages("event"), ...harness.messages("log")];
    expect(JSON.stringify(shared)).not.toContain(SECRET);
  });

  test("a first save that returns after the close still counts", async () => {
    const harness = await startApp([survey()]);
    await track(harness);
    report(harness, "closed");
    report(harness, "responseCreated", "response-1");

    expect(keyOf(savedOf(harness))).toBe(KEY);
  });

  test.each([
    ["is off", null],
    ["ends when the browser closes", "browserClose"],
  ])("a survey whose setting %s keeps no key", async (_reason, duration) => {
    const harness = await startApp([survey(duration)]);
    await answerAndClose(harness);
    await track(harness);

    expect(continueBodies(harness)).toEqual([]);
    expect(keyOf(savedOf(harness))).toBeUndefined();
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("the survey shows without Finish later when the call fails", async () => {
    const harness = await startApp([survey()], { reply: { status: 500, body: "" } });
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(lastProps(harness)).not.toHaveProperty("continueSecret");
  });
});

describe("coming back", () => {
  test("after an app restart it shows again with the earlier answers, despite show once", async () => {
    const saved = await answerAndClose(await startApp([survey()]));

    const harness = await startApp([survey()], { saved, reply: answer(EARLIER) });
    await track(harness, { plan: "free" });

    expect(continueBodies(harness)).toEqual([{ surveyId: "survey-1", key: KEY, requestSecret: true }]);
    expect(lastProps(harness)).toMatchObject({
      continueSecret: SECRET,
      continuedResponse: EARLIER.continuedResponse,
      hiddenFieldsRecord: { plan: "pro" },
      restartHiddenFieldsRecord: { plan: "free" },
    });
  });

  test("closed unfinished, it stays away until the app starts again", async () => {
    const harness = await startApp([survey()]);
    await answerAndClose(harness);
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("closed unfinished, a survey that may repeat shows again once its time is over", async () => {
    const harness = await startApp([survey("24h", { displayOption: "respondMultiple", recontactDays: 0 })]);
    await answerAndClose(harness);
    await advanceHoursWithRefresh(harness, 23);
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);

    await harness.advance(2 * HOUR_MS);
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
  });

  test("finishing ends it, and show once counts again", async () => {
    const saved = await answerAndClose(await startApp([survey()]));
    const harness = await startApp([survey()], { saved, reply: answer(EARLIER) });
    await track(harness);
    report(harness, "finished", "response-1");
    report(harness, "closed");
    expect(keyOf(savedOf(harness))).toBeUndefined();

    const next = await startApp([survey()], { saved: savedOf(harness) });
    await track(next);
    expect(next.shownSurveyIds()).toEqual([]);
  });

  test("with nothing left to continue the key goes, and show once keeps the survey away", async () => {
    const saved = await answerAndClose(await startApp([survey()]));
    const harness = await startApp([survey()], { saved });
    await track(harness);

    expect(keyOf(savedOf(harness))).toBeUndefined();
    expect(harness.shownSurveyIds()).toEqual([]);
  });

  test("with nothing left to continue, a survey that may repeat opens with the new secret", async () => {
    const repeating = survey("1w", { displayOption: "respondMultiple" });
    const saved = await answerAndClose(await startApp([repeating]));
    const secret = "n".repeat(43);
    const harness = await startApp([repeating], { saved, reply: answer({ ...NOTHING, secret }) });
    await track(harness);

    expect(lastProps(harness)).toMatchObject({ continueSecret: secret });
    expect(lastProps(harness)).not.toHaveProperty("continuedResponse");
  });

  test("the survey is skipped, and the key stays, when the earlier answers can't be fetched", async () => {
    const saved = await answerAndClose(await startApp([survey()]));
    const harness = await startApp([survey()], { saved, reply: "network" });
    await track(harness);
    await harness.advance(60_000);

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(keyOf(savedOf(harness) ?? saved)).toBe(KEY);
  });

  test("after a Restart the new response's key replaces the old one", async () => {
    const saved = await answerAndClose(await startApp([survey()]));
    const harness = await startApp([survey()], { saved, reply: answer(EARLIER) });
    await track(harness);
    report(harness, "responseCreated", "response-2");
    // A late finish of the first response is not about this one.
    report(harness, "finished", "response-1");

    expect(keyOf(savedOf(harness))).toBe(`response-2.${SECRET}`);
  });
});

describe("when the key goes", () => {
  test("logout removes it", async () => {
    const harness = await startApp([survey()]);
    await answerAndClose(harness);
    await harness.run("logout");

    expect(savedOf(harness)).not.toContain(SECRET);
  });

  test("identifying an anonymous user keeps it, another user doesn't get it", async () => {
    const harness = await startApp([survey()]);
    await answerAndClose(harness);
    harness.route(isUserRequest, (request) => {
      const { userId } = JSON.parse(request.body ?? "{}") as { userId: string };
      return { status: 200, body: userBody(makeUserState({ userId })) };
    });

    await harness.run("setUserId", { userId: "ada" });
    await harness.advance(1_000);
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: "ada" } } });
    expect(keyOf(savedOf(harness))).toBe(KEY);

    await harness.run("setUserId", { userId: "bob" });
    await harness.advance(1_000);
    expect(savedOf(harness)).not.toContain(SECRET);
  });

  test("it stays past its survey's time: a later answer, which the SDKs don't report, can have extended it", async () => {
    const harness = await startApp([survey("24h")]);
    await answerAndClose(harness);
    await advanceHoursWithRefresh(harness, 48);

    expect(keyOf(savedOf(harness))).toBe(KEY);
  });

  test("it goes after the longest time there is, counted from the close", async () => {
    const harness = await startApp([survey("24h")]);
    await track(harness);
    report(harness, "responseCreated", "response-1");
    // At the first check, the key is over a month old only if cleanup counts from creation.
    await harness.advance(2 * HOUR_MS);
    report(harness, "closed");

    await advanceHoursWithRefresh(harness, 30 * 24 - 1);
    expect(keyOf(savedOf(harness))).toBe(KEY);
    await harness.advance(2 * HOUR_MS);
    expect(keyOf(savedOf(harness))).toBeUndefined();
  });

  test("continuing counts as a sign of life, also when the app ends without a close", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const saved = await answerAndClose(await startApp([survey("1m")]));
    vi.setSystemTime(Date.now() + 29 * 24 * HOUR_MS);
    const continued = await startApp([survey("1m")], { saved, reply: answer(EARLIER) });
    await track(continued);
    const savedOnReturn = savedOf(continued);

    vi.setSystemTime(Date.now() + 3 * 24 * HOUR_MS);
    const later = await startApp([survey("1m")], { saved: savedOnReturn, reply: answer(EARLIER) });
    await track(later);

    expect(lastProps(later)).toMatchObject({ continuedResponse: EARLIER.continuedResponse });
  });

  test("it stays while its survey is off the list", async () => {
    const saved = await answerAndClose(await startApp([survey()]));
    const harness = await startApp([survey("1w", { id: "survey-2" })], { saved });
    await track(harness);

    expect(keyOf(savedOf(harness))).toBe(KEY);
  });
});
