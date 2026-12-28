import { describe, expect, test } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
} from "@/tests/fixtures";
import { type THarness, createHarness, isUserRequest } from "@/tests/harness";
import { SEGMENT, setUp, track } from "./__mocks__/widget-setup";

// ENG-8211: the renderer reports what the server saved once the save returns, which can be after the
// respondent closed the survey. The server has it, so SDK Core counts it too.
describe("a callback that arrives after survey.closed", () => {
  // "Show until responded": the survey shows on every trigger until the visitor has responded.
  const setUpUntilResponded = () => setUp([makeSurvey({ displayOption: "displayMultiple" })]);
  const savedUserData = (harness: THarness) =>
    (harness.lastSaved() as { user: { data: { responses: string[]; displays: { surveyId: string }[] } } })
      .user.data;

  const showThenClose = async (harness: THarness): Promise<string> => {
    await track(harness);
    const id = harness.showIdOf("survey-1");
    harness.receive({ type: "survey.closed", id });
    await harness.settle();
    return id;
  };

  test("a late survey.responseCreated counts the survey as answered, so it doesn't show again", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    await harness.settle();
    await track(harness);

    expect(savedUserData(harness).responses).toEqual(["survey-1"]);
    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: false },
    ]);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  // Android forwards only a late `finished` once the show ended, never a late `responseCreated`.
  test("a late survey.finished alone counts the survey as answered", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();
    await track(harness);

    expect(savedUserData(harness).responses).toEqual(["survey-1"]);
    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: true },
    ]);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a late survey.responseCreated and survey.finished record the response once", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(savedUserData(harness).responses).toEqual(["survey-1"]);
    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: false },
      { surveyId: "survey-1", responseId: "response-1", finished: true },
    ]);
  });

  test("a late survey.displayCreated counts the display", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    harness.receive({ type: "survey.displayCreated", id });
    await harness.settle();

    expect(savedUserData(harness).displays.map(({ surveyId }) => surveyId)).toEqual(["survey-1"]);
  });

  // The renderer doesn't wait for the display before it sends the response, so a slow display can
  // return after the respondent finished and the ending card closed the survey.
  test("a survey.displayCreated after survey.finished and survey.closed still counts the display", async () => {
    const harness = await setUp([makeSurvey({ displayOption: "displayOnce" })]);
    await track(harness);
    const id = harness.showIdOf("survey-1");

    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    harness.receive({ type: "survey.closed", id });
    await harness.settle();
    harness.receive({ type: "survey.displayCreated", id });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();
    await track(harness);

    expect(savedUserData(harness).displays.map(({ surveyId }) => surveyId)).toEqual(["survey-1"]);
    expect(harness.events("formbricks_response_submitted")).toHaveLength(1);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a late callback for the last show leaves the next show alone", async () => {
    const harness = await setUpUntilResponded();
    const firstId = await showThenClose(harness);
    await track(harness);
    const secondId = harness.showIdOf("survey-1");

    harness.receive({ type: "survey.responseCreated", id: firstId, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id: firstId, responseId: "response-1" });
    await harness.settle();

    // The second show is still open: it holds the guard and hasn't closed.
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
    expect(harness.events("formbricks_survey_closed")).toEqual([{ surveyId: "survey-1" }]);

    harness.receive({ type: "survey.finished", id: secondId, responseId: "response-2" });
    harness.receive({ type: "survey.closed", id: secondId });
    await harness.settle();

    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: false },
      { surveyId: "survey-1", responseId: "response-1", finished: true },
      { surveyId: "survey-1", responseId: "response-2", finished: true },
    ]);
    expect(harness.events("formbricks_survey_closed")).toEqual([
      { surveyId: "survey-1" },
      { surveyId: "survey-1" },
    ]);
  });

  test("after a logout, a late callback writes nothing into the next user's state", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    await harness.run("logout");
    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(savedUserData(harness).responses).toEqual([]);
    expect(harness.events("formbricks_response_submitted")).toEqual([]);
  });

  test("after a forced setup for another workspace, a late callback writes nothing into its state", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    await harness.run("setup", { workspaceId: "workspace-2", appUrl: APP_URL, force: true });
    harness.receive({ type: "survey.displayCreated", id });
    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    await harness.settle();

    expect(savedUserData(harness).responses).toEqual([]);
    expect(savedUserData(harness).displays).toEqual([]);
    expect(harness.events("formbricks_response_submitted")).toEqual([]);
  });

  test("after a forced refresh fails, a late callback writes nothing into the next workspace's state", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    let offline = true;
    harness.route(
      () => offline,
      () => "network"
    );
    expect(
      await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL, force: true }, 60_000)
    ).toMatchObject({ error: { code: "network_error" } });
    offline = false;

    await harness.run("setup", { workspaceId: "workspace-2", appUrl: APP_URL });
    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    await harness.settle();

    expect(savedUserData(harness).responses).toEqual([]);
    expect(harness.events("formbricks_response_submitted")).toEqual([]);
  });

  test("a survey still open when a forced refresh fails closes before the next workspace sets up", async () => {
    const harness = await setUpUntilResponded();
    await track(harness);
    const id = harness.showIdOf("survey-1");

    let offline = true;
    harness.route(
      () => offline,
      () => "network"
    );
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL, force: true }, 60_000);
    offline = false;

    await harness.run("setup", { workspaceId: "workspace-2", appUrl: APP_URL });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(harness.messages("survey.close").map((message) => message.id)).toEqual([id]);
    expect(savedUserData(harness).responses).toEqual([]);
    expect(harness.events("formbricks_response_submitted")).toEqual([]);
  });
});

describe("the segment refresh after an interaction", () => {
  const INTERACTIONS = [
    ["survey.displayCreated", "onDisplay"],
    ["survey.responseCreated", "onResponse"],
    ["survey.finished", "onFinished"],
  ] as const;

  const showTo = async ({
    userId,
    interactionRefresh,
  }: {
    userId: string | null;
    interactionRefresh?: { onDisplay: boolean; onResponse: boolean; onFinished: boolean };
  }) => {
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState({
        surveys: [makeSurvey({ segment: SEGMENT, ...(interactionRefresh && { interactionRefresh }) })],
      }),
      user: makeUserState({ userId, segments: [SEGMENT.id] }, inMinutes(30)),
    });
    harness.start();
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    if (userId) await harness.run("setUserId", { userId });
    await track(harness);
    return harness;
  };

  /** Sends one interaction and counts the `/user` calls it caused once the queue's debounce has run. */
  const userCallsAfter = async (harness: THarness, type: string): Promise<number> => {
    const before = harness.requests(isUserRequest).length;
    harness.receive({ type, id: harness.showIdOf("survey-1"), responseId: "response-1" });
    await harness.advance(1_000);
    return harness.requests(isUserRequest).length - before;
  };

  test("refreshes on each interaction the survey's interactionRefresh enables", async () => {
    const harness = await showTo({
      userId: "user-abc",
      interactionRefresh: { onDisplay: true, onResponse: true, onFinished: true },
    });

    for (const [type] of INTERACTIONS) expect(await userCallsAfter(harness, type), type).toBe(1);
    expect(JSON.parse(harness.requests(isUserRequest).at(-1)?.body ?? "")).toMatchObject({
      userId: "user-abc",
    });
  });

  test("never refreshes for a survey without interactionRefresh", async () => {
    const harness = await showTo({ userId: "user-abc" });

    for (const [type] of INTERACTIONS) expect(await userCallsAfter(harness, type), type).toBe(0);
  });

  test("never refreshes for an anonymous user", async () => {
    const harness = await showTo({
      userId: null,
      interactionRefresh: { onDisplay: true, onResponse: true, onFinished: true },
    });

    for (const [type] of INTERACTIONS) expect(await userCallsAfter(harness, type), type).toBe(0);
  });

  test("gates each interaction on its own (seen-only refreshes on display only)", async () => {
    const harness = await showTo({
      userId: "user-abc",
      interactionRefresh: { onDisplay: true, onResponse: false, onFinished: false },
    });

    expect(await userCallsAfter(harness, "survey.displayCreated")).toBe(1);
    expect(await userCallsAfter(harness, "survey.responseCreated")).toBe(0);
    expect(await userCallsAfter(harness, "survey.finished")).toBe(0);
  });
});
