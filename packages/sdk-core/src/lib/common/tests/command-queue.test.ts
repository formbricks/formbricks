import { afterEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeActionClass,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
  userBody,
} from "@/tests/fixtures";
import { createHarness, createSetUpHarness, isUserRequest } from "@/tests/harness";

/*
 * Moved from packages/js-core/src/lib/common/tests/command-queue.test.ts, status.test.ts, logger.test.ts,
 * debug.test.ts and events.test.ts, and driven through the bridge.
 *
 * Changed for the bridge (ENG-7623 #7): a command is answered once it has run, where the old queue
 * resolved `add()` as soon as a command was queued.
 *
 * Not moved: the singleton cases; the log line format and timestamp (the shell writes the line now);
 * `formbricks.on()`/`off()`, the `dataLayer` push and the debug event buffer for late subscribers, which
 * belong to the web shell (ENG-7732).
 */

afterEach(() => {
  vi.useRealTimers();
});

describe("the command queue", () => {
  test("runs commands in the order they came, and answers each once it has run", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ surveys: [], actionClasses: [makeActionClass()] }) });
    harness.start();

    const ids = [
      harness.command("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL }),
      harness.command("setAppearance", { appearance: "dark" }),
      harness.command("track", { code: "checkout" }),
      harness.command("logout"),
    ];
    await harness.advance(1_000);

    // setAppearance isn't queued, so it answers first; the queued ones answer in order.
    expect(harness.messages("command.result").map((result) => result.id)).toEqual([
      ids[1],
      ids[0],
      ids[2],
      ids[3],
    ]);
    expect(harness.messages("command.result").every((result) => "ok" in result)).toBe(true);
  });

  test("a failed command is logged as a global error, and the queue keeps going", async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState({ surveys: [makeSurvey()] }) });

    harness.command("track", { code: "unknown" });
    const next = harness.command("track", { code: "checkout" });
    await harness.advance(100);

    expect(harness.logs("error")).toContainEqual(
      expect.stringMatching(/^Global error: invalid_code - Action with identifier 'unknown'/)
    );
    expect(harness.resultOf(next)).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("an action waits for the user update queued before it", async () => {
    const segment = { id: "segment-1", hasFilters: true };
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [makeSurvey({ segment })] }),
    });
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1", segments: [segment.id] }, inMinutes(30))),
    }));

    // Not awaited: track is queued right behind setUserId.
    harness.command("setUserId", { userId: "user-1" });
    await harness.run("track", { code: "checkout" });

    expect(harness.logs("debug")).toContain(
      "Waiting for pending updates to complete before executing command"
    );
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});

describe("debug events", () => {
  test("cost nothing outside debug mode", async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState({ surveys: [makeSurvey()] }) });

    await harness.run("track", { code: "checkout" });

    expect(harness.events("formbricks_debug")).toEqual([]);
  });

  test("in debug mode, say why each survey on the trigger did or didn't show", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
    const workspace = makeWorkspaceState({
      surveys: [
        makeSurvey({ id: "sampled-out", displayPercentage: 10 }),
        makeSurvey({ id: "shown" }),
        makeSurvey({ id: "blocked" }),
      ],
    });
    const harness = await createSetUpHarness({ workspace, start: { debug: true } });

    await harness.run("track", { code: "checkout" });
    random.mockRestore();

    expect(
      harness.events("formbricks_debug").map((event) => {
        const { surveyId, outcome } = event as { surveyId: string; outcome: string };
        return [surveyId, outcome];
      })
    ).toEqual([
      ["sampled-out", "notSampled"],
      ["blocked", "anotherSurveyOpen"],
      // Reported when it reaches the screen, after its (zero) delay: after the trigger's loop.
      ["shown", "shown"],
    ]);
  });
});

describe("host events", () => {
  test("go to the shell as event messages under their formbricks_ names", async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState({ surveys: [makeSurvey()] }) });
    await harness.run("track", { code: "checkout" });
    harness.receive({ type: "survey.closed", id: harness.showIdOf("survey-1") });
    await harness.settle();

    const names = harness.messages("event").map((event) => event.name);
    expect(names).toEqual([
      "workspace_refreshed",
      "formbricks_setup_successful",
      "formbricks_action_tracked",
      "formbricks_survey_shown",
      "formbricks_survey_closed",
    ]);
  });
});
