import { afterEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  environmentBody,
  inMinutes,
  makeSavedData,
  makeSurvey,
  makeWorkspaceState,
} from "@/tests/fixtures";
import { type THarness, createHarness, createSetUpHarness, isEnvironmentRequest } from "@/tests/harness";

/*
 * Spec "Testing Decisions" 5: how SDK Core behaves when the network, the storage or the renderer fails.
 * Every test also checks that the next action still works. Driven through the bridge only.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };
const WORKSPACE = makeWorkspaceState({ surveys: [makeSurvey()] });
const OK = { status: 200, body: environmentBody(WORKSPACE) };

/** The times (fake clock, ms since the harness began) at which each environment request went out. */
const trackRequestTimes = (harness: THarness): number[] => {
  const times: number[] = [];
  const begin = Date.now();
  harness.route(isEnvironmentRequest, () => {
    times.push(Date.now() - begin);
    return "hang";
  });
  return times;
};

/** Answers the environment requests in turn with these replies; the last one repeats. */
const answerInTurn = (harness: THarness, replies: Parameters<THarness["respond"]>[1][]): void => {
  let call = 0;
  harness.route(isEnvironmentRequest, () => {
    const reply = replies[Math.min(call, replies.length - 1)];
    call += 1;
    return reply;
  });
};

/** The next action works: a setup in this run succeeds and a track shows the survey. */
const expectNextActionWorks = async (harness: THarness): Promise<void> => {
  harness.route(isEnvironmentRequest, () => OK);
  expect(await harness.run("setup", SETUP, 60_000)).toMatchObject({ ok: true });
  expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
  expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
};

describe("network failures (ENG-7620 #3)", () => {
  test("a timeout is tried 2 more times, each after a longer wait, then the setup fails", async () => {
    const harness = await createHarness();
    const times = trackRequestTimes(harness);
    harness.start();

    const setupId = harness.command("setup", SETUP);
    await harness.advance(33_999);
    expect(harness.resultOf(setupId)).toBeUndefined();
    await harness.advance(1);

    expect(harness.resultOf(setupId)).toMatchObject({ error: { code: "network_error" } });
    // 10 s timeout, wait 1 s, 10 s timeout, wait 3 s, 10 s timeout.
    expect(times).toEqual([0, 11_000, 24_000]);
    await expectNextActionWorks(harness);
  });

  test("a network error is tried again", async () => {
    const harness = await createHarness();
    answerInTurn(harness, ["network", OK]);
    harness.start();

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(2);
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
  });

  test("a 5xx is tried again, and a later success sets up", async () => {
    const harness = await createHarness();
    answerInTurn(harness, [{ status: 503, body: "<html>busy</html>" }, { status: 500, body: "{}" }, OK]);
    harness.start();

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(3);
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test.each([429, 503])("a %i waits for the Retry-After the server sent", async (status) => {
    const harness = await createHarness();
    const times: number[] = [];
    const begin = Date.now();
    let call = 0;
    harness.route(isEnvironmentRequest, () => {
      times.push(Date.now() - begin);
      call += 1;
      return call === 1 ? { status, headers: { "retry-after": "7" }, body: "{}" } : OK;
    });
    harness.start();

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(times).toEqual([0, 7_000]);
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
  });

  test("a 429 without Retry-After waits like any other retry", async () => {
    const harness = await createHarness();
    const times: number[] = [];
    const begin = Date.now();
    harness.route(isEnvironmentRequest, () => {
      times.push(Date.now() - begin);
      return times.length === 1 ? { status: 429, body: "{}" } : OK;
    });
    harness.start();

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(times).toEqual([0, 1_000]);
  });

  test.each([
    [400, "network_error"],
    [404, "network_error"],
    [403, "forbidden"],
  ])("a %i is never tried again", async (status, code) => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => ({
      status,
      body: JSON.stringify({ code: status === 403 ? "forbidden" : "not_found", message: "No" }),
    }));
    harness.start();

    expect(await harness.run("setup", SETUP)).toMatchObject({ error: { code } });

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
    await expectNextActionWorks(harness);
  });

  test("a late answer to a request that timed out is ignored; the retry's answer counts", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "hang");
    harness.start();

    const setupId = harness.command("setup", SETUP);
    await harness.advance(11_000);
    const [first, second] = harness.requests(isEnvironmentRequest);
    expect(second).toBeDefined();

    // The first request's answer arrives now, after its timeout: an empty workspace that must not count.
    harness.respond(first.id, { status: 200, body: environmentBody(makeWorkspaceState({ surveys: [] })) });
    await harness.settle();
    expect(harness.resultOf(setupId)).toBeUndefined();

    harness.respond(second.id, OK);
    await harness.advance(1);
    expect(harness.resultOf(setupId)).toMatchObject({ ok: true });
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});

describe("setup failures (ENG-7620 #4)", () => {
  test("a failed first setup, after its retries, puts the SDK in the 10-minute error state", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => ({ status: 500, body: "{}" }));
    harness.start();

    expect(await harness.run("setup", SETUP, 60_000)).toMatchObject({ error: { code: "network_error" } });

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(3);
    const errorState = harness.lastSaved() as { status: { value: string; expiresAt: string } };
    expect(errorState.status.value).toBe("error");
    const errorFor = new Date(errorState.status.expiresAt).getTime() - Date.now();
    expect(errorFor).toBeGreaterThan(9.9 * 60_000);
    expect(errorFor).toBeLessThanOrEqual(10 * 60_000);

    // The next start obeys it and sends nothing; once it has run out, setup works again.
    const next = await createHarness();
    next.route(isEnvironmentRequest, () => OK);
    next.start({ saved: harness.messages("storage.save").at(-1)?.value ?? null });
    expect(await next.run("setup", SETUP)).toMatchObject({ ok: true });
    expect(next.requests()).toEqual([]);
  });

  test("debug mode skips the error state: the next start sets up right away", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => ({ status: 500, body: "{}" }));
    harness.start();
    await harness.run("setup", SETUP, 60_000);

    const next = await createHarness();
    next.route(isEnvironmentRequest, () => OK);
    next.start({ saved: harness.messages("storage.save").at(-1)?.value ?? null, debug: true });
    expect(await next.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(next.requests(isEnvironmentRequest)).toHaveLength(1);
    expect(await next.run("track", { code: "checkout" })).toMatchObject({ ok: true });
  });

  test("a failed refresh of saved state is not set up, with no wait, and the 60 s check recovers it", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "network");
    harness.start({ saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }) });

    expect(await harness.run("setup", SETUP, 60_000)).toMatchObject({ error: { code: "network_error" } });
    expect(harness.events("formbricks_setup_failed")).toEqual([{ reason: "network_error" }]);
    // No 10-minute error state: the saved data keeps its success status.
    expect(harness.messages("storage.save").map((m) => JSON.parse(m.value) as unknown)).not.toContainEqual(
      expect.objectContaining({ status: expect.objectContaining({ value: "error" }) })
    );
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ error: { code: "not_setup" } });

    harness.route(isEnvironmentRequest, () => OK);
    await harness.advance(60_000);

    expect(harness.events("formbricks_setup_successful")).toEqual([{ workspaceId: WORKSPACE_ID }]);
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  const FORBIDDEN = { status: 403, body: JSON.stringify({ code: "forbidden", message: "No access" }) };

  test("a refresh of saved state the server refuses answers forbidden and is not retried, as a first setup", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => FORBIDDEN);
    harness.start({ saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }) });

    expect(await harness.run("setup", SETUP, 60_000)).toMatchObject({ error: { code: "forbidden" } });
    expect(harness.events("formbricks_setup_failed")).toEqual([{ reason: "forbidden" }]);

    const requestCount = harness.requests().length;
    harness.route(isEnvironmentRequest, () => OK);
    await harness.advance(120_000);
    expect(harness.requests()).toHaveLength(requestCount);
    expect(harness.events("formbricks_setup_successful")).toEqual([]);
  });

  test("the 60 s check stops once a retry is refused", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "network");
    harness.start({ saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }) });
    await harness.run("setup", SETUP, 60_000);

    harness.route(isEnvironmentRequest, () => FORBIDDEN);
    await harness.advance(60_000);
    const requestCount = harness.requests().length;
    harness.route(isEnvironmentRequest, () => OK);
    await harness.advance(120_000);

    expect(harness.requests()).toHaveLength(requestCount);
    expect(harness.events("formbricks_setup_successful")).toEqual([]);
  });

  test.each([400, 404])(
    "a refresh of saved state answered %i is final: asked once, never by the 60 s check",
    async (status) => {
      const harness = await createHarness();
      const times: number[] = [];
      const begin = Date.now();
      harness.route(isEnvironmentRequest, () => {
        times.push(Date.now() - begin);
        return { status, body: "{}" };
      });
      harness.start({
        saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }),
      });

      expect(await harness.run("setup", SETUP, 60_000)).toMatchObject({ error: { code: "network_error" } });
      const atSetup = times.length;
      await harness.advance(125_000);

      expect(times).toHaveLength(atSetup);
      expect(times.every((time) => time < 60_000)).toBe(true);
      expect(harness.events("formbricks_setup_successful")).toEqual([]);
    }
  );

  test.each([
    ["a 503", { status: 503, body: "{}" }],
    ["a 408", { status: 408, body: "{}" }],
    ["a 429", { status: 429, body: "{}" }],
  ] as const)(
    "a refresh of saved state answered with %s is still tried again by the 60 s check",
    async (_, reply) => {
      const harness = await createHarness();
      harness.route(isEnvironmentRequest, () => reply);
      harness.start({
        saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }),
      });
      await harness.run("setup", SETUP, 60_000);

      harness.route(isEnvironmentRequest, () => OK);
      await harness.advance(60_000);

      expect(harness.events("formbricks_setup_successful")).toEqual([{ workspaceId: WORKSPACE_ID }]);
    }
  );

  test.each([400, 404])("the 60 s check stops once a retry is answered %i", async (status) => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "network");
    harness.start({ saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }) });
    await harness.run("setup", SETUP, 60_000);

    harness.route(isEnvironmentRequest, () => ({ status, body: "{}" }));
    await harness.advance(60_000);
    const requestCount = harness.requests().length;
    harness.route(isEnvironmentRequest, () => OK);
    await harness.advance(120_000);

    expect(harness.requests()).toHaveLength(requestCount);
    expect(harness.events("formbricks_setup_successful")).toEqual([]);
  });

  test("a setup while the 60 s check's refresh is out completes once: the check it replaced stays quiet", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "network");
    harness.start({ saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }) });
    await harness.run("setup", SETUP, 60_000);
    harness.route(isEnvironmentRequest, () => "hang");
    await harness.advance(60_000);
    const checkRefresh = harness.requests(isEnvironmentRequest).at(-1);

    harness.route(isEnvironmentRequest, () => OK);
    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });
    harness.respond(checkRefresh?.id ?? "", OK);
    await harness.settle();

    expect(harness.events("formbricks_setup_successful")).toEqual([{ workspaceId: WORKSPACE_ID }]);
  });

  test("a setup for another workspace while the 60 s check's refresh is out keeps its own workspace", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "network");
    harness.start({ saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }) });
    await harness.run("setup", SETUP, 60_000);
    harness.route(isEnvironmentRequest, () => "hang");
    await harness.advance(60_000);
    const checkRefresh = harness.requests(isEnvironmentRequest).at(-1);

    const otherWorkspace = makeWorkspaceState({ surveys: [makeSurvey({ id: "survey-2" })] });
    harness.route(isEnvironmentRequest, () => ({ status: 200, body: environmentBody(otherWorkspace) }));
    expect(await harness.run("setup", { ...SETUP, workspaceId: "workspace-2" })).toMatchObject({ ok: true });
    harness.respond(checkRefresh?.id ?? "", OK);
    await harness.settle();

    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-2"]);
    expect(harness.lastSaved()).toMatchObject({ workspaceId: "workspace-2", workspace: otherWorkspace });
  });

  test("while the refresh keeps failing, the 60 s check keeps trying every minute", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "network");
    harness.start({ saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }) });
    await harness.run("setup", SETUP, 60_000);
    const afterSetup = harness.requests(isEnvironmentRequest).length;

    await harness.advance(60_000);
    const afterFirstCheck = harness.requests(isEnvironmentRequest).length;
    await harness.advance(60_000);

    expect(afterFirstCheck).toBeGreaterThan(afterSetup);
    expect(harness.requests(isEnvironmentRequest).length).toBeGreaterThan(afterFirstCheck);
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ error: { code: "not_setup" } });
  });
});

describe("storage failures", () => {
  test.each([
    ["{broken"],
    ["42"],
    ["[]"],
    ['"text"'],
    ["null"],
    ['{"workspaceId":"workspace-1"}'],
    ['{"user":{}}'],
    ['{"user":{"data":{}}}'],
  ])("an invalid saved value %s means a clean start", async (saved) => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => OK);
    harness.start({ saved });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a failed save is the shell's to log: SDK Core carries on", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => OK);
    harness.failSend((message) => message.type === "storage.save");
    harness.start();

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});

describe("render failures (the stuck survey-showing flag)", () => {
  test.each([["load error"], ["timeout"], ["render error"]])(
    "survey.failed with %s ends the show, and the next track shows a survey",
    async (reason) => {
      const harness = await createSetUpHarness({ workspace: WORKSPACE });
      await harness.run("track", { code: "checkout" });

      harness.receive({ type: "survey.failed", id: harness.showIdOf("survey-1"), reason });
      await harness.settle();

      expect(harness.logs("warn")).toContain(`Survey "survey-1" could not be shown: ${reason}`);
      await harness.run("track", { code: "checkout" });
      expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
    }
  );

  test("when SDK Core's own renderer call throws, the flag is cleared", async () => {
    const harness = await createSetUpHarness({ workspace: WORKSPACE });
    harness.failSend((message) => message.type === "survey.show");

    await harness.run("track", { code: "checkout" });
    expect(harness.logs("error")).toContainEqual(
      expect.stringContaining('Survey "survey-1" could not be shown')
    );

    harness.failSend(() => false);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a survey whose props can't be built is dropped, and the next one can show", async () => {
    // No styling in the settings: building the renderer's props throws.
    const settings = {
      ...WORKSPACE.data.settings,
      styling: undefined,
    } as unknown as typeof WORKSPACE.data.settings;
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState({ settings }) });

    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.logs("error")).toContainEqual(
      expect.stringContaining('Survey "survey-1" could not be shown')
    );

    harness.route(isEnvironmentRequest, () => OK);
    harness.receive({ type: "command", id: "force", name: "setup", args: { ...SETUP, force: true } });
    await harness.advance(1);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});
