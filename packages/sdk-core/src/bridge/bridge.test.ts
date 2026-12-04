import { afterEach, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  APP_URL,
  WORKSPACE_ID,
  environmentBody,
  inMinutes,
  makeSavedData,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
  userBody,
} from "@/tests/fixtures";
import { createHarness, createSetUpHarness, isEnvironmentRequest, isUserRequest } from "@/tests/harness";

// The bridge contract (spec section 3, ENG-7623). Every test drives SDK Core as a shell would.

afterEach(() => {
  vi.useRealTimers();
});

const SETUP_ARGS = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };

describe("start and ready", () => {
  test("answers start with ready, naming protocol 1 and SDK Core's own version", async () => {
    const { version } = JSON.parse(readFileSync(resolve(__dirname, "../../package.json"), "utf8")) as {
      version: string;
    };
    const harness = await createHarness();

    harness.start();

    expect(harness.sent).toEqual([{ type: "ready", protocol: 1, coreVersion: version }]);
  });

  test("ignores everything before start, and a second start", async () => {
    const harness = await createHarness();

    const early = harness.command("setUserId", { userId: "user-1" });
    await harness.settle();
    expect(harness.sent).toEqual([]);
    expect(harness.resultOf(early)).toBeUndefined();

    harness.start();
    harness.start();
    expect(harness.messages("ready")).toHaveLength(1);
  });
});

describe("add-only rules", () => {
  test("ignores unknown messages, broken JSON and unknown fields, and keeps working", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.start({ futureField: { nested: true } } as never);

    harness.receive({ type: "background", reason: "a newer shell" });
    harness.receiveRaw("{not json");
    harness.receiveRaw('"a string"');
    harness.receive([1, 2]);
    harness.receive({ type: "survey.closed", id: "never-shown" });
    harness.receive({ type: "http.response", id: "never-asked", status: 200, headers: {}, body: "{}" });
    await harness.settle();
    expect(harness.sent.map((message) => message.type)).toEqual(["ready"]);

    const result = await harness.run("setup", { ...SETUP_ARGS, someNewOption: 1 });
    expect(result).toEqual({ type: "command.result", id: result.id, ok: true });
  });

  test("answers an unknown command with unsupported", async () => {
    const harness = await createHarness();
    harness.start();

    const result = await harness.run("setBackgroundMode", { on: true });

    expect(result).toEqual({
      type: "command.result",
      id: result.id,
      error: { code: "unsupported", message: expect.stringContaining("setBackgroundMode") },
    });
  });

  test("only the mobile build answers iOS cleanup", async () => {
    const mobile = await createHarness();
    mobile.start();
    expect(await mobile.run("cleanup")).toMatchObject({ ok: true });

    const web = await createHarness({ build: "web" });
    web.start({ platform: "web-shell" });
    expect(await web.run("cleanup")).toMatchObject({ error: { code: "unsupported" } });
  });

  test("answers arguments that aren't an object, or don't fit, with invalid_input", async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState() });

    for (const [name, args] of [
      ["track", "checkout"],
      ["track", { code: 42 }],
      ["setUserId", { userId: ["a"] }],
      ["setAttributes", { attributes: { plan: { nested: true } } }],
      ["setLanguage", {}],
      ["setAppearance", { appearance: "sepia" }],
      ["setEmbeddedData", { data: null }],
      ["clearEmbeddedData", { key: 1 }],
    ] as const) {
      const result = await harness.run(name, args);
      expect(result, name).toMatchObject({ error: { code: "invalid_input" } });
    }
  });

  test("answers a command whose name isn't a string with invalid_input, when it has a string id", async () => {
    const harness = await createHarness();
    harness.start();

    harness.receive({ type: "command", id: "no-name", args: {} });
    harness.receive({ type: "command", id: "number-name", name: 42 });
    harness.receive({ type: "command", name: 42 });
    harness.receive({ type: "command", id: 7, name: 42 });
    await harness.settle();

    expect(harness.messages("command.result")).toEqual([
      {
        type: "command.result",
        id: "no-name",
        error: { code: "invalid_input", message: expect.any(String) },
      },
      {
        type: "command.result",
        id: "number-name",
        error: { code: "invalid_input", message: expect.any(String) },
      },
    ]);
  });

  test("never sends a message outside the protocol-1 set to a shell that lists no features", async () => {
    // The protocol-1 messages as the spec froze them. A message added later must be optional and gated
    // by a feature, so it never reaches this shell.
    const PROTOCOL_1 = [
      "ready",
      "storage.save",
      "storage.remove",
      "http.request",
      "command.result",
      "survey.show",
      "survey.update",
      "survey.close",
      "log",
      "event",
    ];
    const survey = makeSurvey({ id: "survey-1" });
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [survey] }),
      start: { features: [], debug: true },
    });

    await harness.run("setAppearance", { appearance: "dark" });
    await harness.run("track", { code: "checkout" });
    await harness.run("setAppearance", { appearance: "light" });
    await harness.run("setEmbeddedData", { data: { plan: "pro" } });
    await harness.run("logout");
    await harness.advance(5 * 60_000);
    harness.receive({ type: "stop" });

    expect(new Set(harness.sent.map((message) => message.type))).toEqual(
      new Set(PROTOCOL_1.filter((type) => harness.sent.some((message) => message.type === type)))
    );
    for (const message of harness.sent) expect(PROTOCOL_1).toContain(message.type);
  });
});

describe("storage", () => {
  test("a still-valid saved state from start.saved is used right away, with no request", async () => {
    const harness = await createHarness();
    harness.start({ saved: makeSavedData() });

    const result = await harness.run("setup", SETUP_ARGS);

    expect(result).toMatchObject({ ok: true });
    expect(harness.requests()).toEqual([]);
  });

  test("a fresh setup saves the storage shape, in order after removing the old value", async () => {
    const workspace = makeWorkspaceState();
    const harness = await createSetUpHarness({ workspace });

    const storage = harness.sent.filter((message) => message.type.startsWith("storage."));
    expect(storage[0]).toEqual({ type: "storage.remove" });
    expect(harness.lastSaved()).toMatchObject({
      workspaceId: WORKSPACE_ID,
      appUrl: APP_URL,
      workspace,
      user: { expiresAt: null, data: { userId: null, segments: [], displays: [], responses: [] } },
      status: { value: "success", expiresAt: null },
    });
  });

  test("broken saved data means a clean start", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.start({ saved: "{broken" });

    const result = await harness.run("setup", SETUP_ARGS);

    expect(result).toMatchObject({ ok: true });
    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
  });
});

describe("network", () => {
  test("asks the shell for the call: method, URL built as a string, headers and the timeout hint", async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState() });

    expect(harness.requests()[0]).toEqual({
      type: "http.request",
      id: expect.any(String),
      method: "GET",
      // ENG-7623 #16: the environment request names the platform and SDK Core's version.
      url: expect.stringMatching(
        new RegExp(`^${APP_URL}/api/v1/client/${WORKSPACE_ID}/environment\\?sdk=ios&core=\\d+\\.\\d+\\.\\d+$`)
      ),
      headers: { "Content-Type": "application/json" },
      timeoutMs: 10_000,
    });
  });

  test("a request with no answer ends after 10 s, and the late answer is ignored", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "hang");
    harness.start();

    const setupId = harness.command("setup", SETUP_ARGS);
    await harness.advance(10_000);
    // ENG-7620 #3: a timeout is tried again (1 s later), so the setup isn't answered yet.
    expect(harness.resultOf(setupId)).toBeUndefined();
    expect(harness.requests()).toHaveLength(1);
    await harness.advance(1_000);
    expect(harness.requests()).toHaveLength(2);

    const savedCount = harness.messages("storage.save").length;
    harness.respond(harness.requests()[0].id, { status: 200, body: environmentBody(makeWorkspaceState()) });
    await harness.settle();
    expect(harness.messages("storage.save")).toHaveLength(savedCount);

    // The two retries time out too: 10 s + 1 s + 10 s + 3 s + 10 s.
    await harness.advance(23_000);
    expect(harness.resultOf(setupId)).toMatchObject({ error: { code: "network_error" } });
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ error: { code: "not_setup" } });
  });
});

describe("logs", () => {
  test("start.logLevel decides which lines are skipped", async () => {
    const quiet = await createHarness();
    quiet.start({ logLevel: "error" });
    await quiet.run("track", { code: "checkout" });
    expect(quiet.messages("log")).toEqual([]);

    const warn = await createHarness();
    warn.start({ logLevel: "warn" });
    await warn.run("track", { code: "checkout" });
    expect(warn.messages("log").map((message) => message.level)).toEqual(["warn"]);
    expect(warn.logs("warn")).toEqual(["Setup not complete."]);
  });
});

describe("commands", () => {
  test("a command made before setup is dropped with a warning and answered not_setup", async () => {
    const harness = await createHarness();
    harness.start();

    for (const name of ["setUserId", "setAttributes", "setLanguage", "track", "logout"]) {
      const result = await harness.run(name, {
        userId: "u",
        attributes: { a: "b" },
        language: "de",
        code: "c",
      });
      expect(result, name).toMatchObject({ error: { code: "not_setup" } });
    }
    expect(harness.logs("warn")).toHaveLength(5);
  });

  test("a command made while setup runs waits behind it", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "hang");
    harness.start();

    harness.command("setup", SETUP_ARGS);
    const trackId = harness.command("track", { code: "checkout" });
    await harness.advance(100);
    expect(harness.resultOf(trackId)).toBeUndefined();

    harness.respond(harness.requests()[0].id, {
      status: 200,
      body: environmentBody(makeWorkspaceState({ surveys: [makeSurvey()] })),
    });
    await harness.advance(100);
    expect(harness.resultOf(trackId)).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("Embedded Data set after a user switch still waiting in the queue survives that switch", async () => {
    const segment = { id: "open", hasFilters: false };
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "hang");
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-2", segments: [segment.id] })),
    }));
    harness.start({
      saved: makeSavedData({
        workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }),
        user: makeUserState({ userId: "user-1", segments: [segment.id] }, inMinutes(60)),
      }),
    });

    harness.command("setup", SETUP_ARGS);
    harness.command("setUserId", { userId: "user-2" });
    harness.command("setEmbeddedData", { data: { plan: "pro", screen: "home" } });
    harness.command("clearEmbeddedData", { key: "screen" });
    harness.respond(harness.requests(isEnvironmentRequest)[0].id, {
      status: 200,
      body: environmentBody(makeWorkspaceState({ surveys: [makeSurvey({ segment })] })),
    });
    await harness.advance(1_000);
    await harness.run("track", { code: "checkout" });

    expect(harness.messages("survey.show")[0].props.hiddenFieldsRecord).toEqual({ plan: "pro" });
  });

  test("answers track for an unknown code with invalid_input", async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState() });

    const result = await harness.run("track", { code: "nope" });

    expect(result).toMatchObject({
      error: { code: "invalid_input", message: expect.stringContaining("nope") },
    });
  });

  test("answers a setup without a workspaceId with invalid_input", async () => {
    const harness = await createHarness();
    harness.start();

    expect(await harness.run("setup", { appUrl: APP_URL })).toMatchObject({
      error: { code: "invalid_input" },
    });
    expect(await harness.run("setup", { workspaceId: WORKSPACE_ID })).toMatchObject({
      error: { code: "invalid_input" },
    });
  });

  test("answers a failed first setup with network_error, or forbidden when the server says so", async () => {
    const failing = await createHarness();
    failing.route(isEnvironmentRequest, () => ({ status: 500, body: JSON.stringify({ message: "down" }) }));
    failing.start();
    expect(await failing.run("setup", SETUP_ARGS)).toMatchObject({ error: { code: "network_error" } });

    const forbidden = await createHarness();
    forbidden.route(isEnvironmentRequest, () => ({
      status: 403,
      body: JSON.stringify({ code: "forbidden", message: "no access" }),
    }));
    forbidden.start();
    expect(await forbidden.run("setup", SETUP_ARGS)).toMatchObject({ error: { code: "forbidden" } });
  });
});

describe("showing a survey", () => {
  const setUp = () =>
    createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [makeSurvey({ id: "survey-1" }), makeSurvey({ id: "survey-2" })],
      }),
    });

  test("sends survey.show with the renderer's props", async () => {
    const harness = await setUp();

    await harness.run("track", { code: "checkout" });

    const [show] = harness.messages("survey.show");
    expect(show.props).toEqual({
      survey: expect.objectContaining({ id: "survey-1" }),
      appUrl: APP_URL,
      workspaceId: WORKSPACE_ID,
      isBrandingEnabled: true,
      languageCode: "default",
      placement: "bottomRight",
      clickOutside: true,
      overlay: "none",
      styling: { allowStyleOverwrite: false },
      appearance: "light",
      customCss: {},
      hiddenFieldsRecord: {},
    });
  });

  test("SDK Core alone decides one survey at a time: a second match while one is open is never sent", async () => {
    const harness = await setUp();

    await harness.run("track", { code: "checkout" });
    await harness.run("track", { code: "checkout" });

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("survey.closed ends the show: the closed event goes out and the next survey can show", async () => {
    const harness = await setUp();
    await harness.run("track", { code: "checkout" });

    harness.receive({ type: "survey.closed", id: harness.showIdOf("survey-1") });
    await harness.settle();
    expect(harness.events("formbricks_survey_closed")).toEqual([{ surveyId: "survey-1" }]);

    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
  });

  test("survey.failed ends the show too, so a failed render never leaves the guard stuck", async () => {
    const harness = await setUp();
    await harness.run("track", { code: "checkout" });

    harness.receive({ type: "survey.failed", id: harness.showIdOf("survey-1"), reason: "load error" });
    await harness.settle();
    expect(harness.logs("warn")).toContainEqual(expect.stringContaining("load error"));

    // A second end of the same show is ignored: exactly one ends it.
    harness.receive({ type: "survey.closed", id: harness.showIdOf("survey-1") });
    await harness.settle();
    expect(harness.events("formbricks_survey_closed")).toHaveLength(1);

    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
  });

  test("survey callbacks update the saved history", async () => {
    const harness = await setUp();
    await harness.run("track", { code: "checkout" });
    const id = harness.showIdOf("survey-1");

    harness.receive({ type: "survey.displayCreated", id });
    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(harness.lastSaved()).toMatchObject({
      user: {
        data: {
          displays: [{ surveyId: "survey-1", createdAt: expect.any(String) }],
          responses: ["survey-1"],
          lastDisplayAt: expect.any(String),
        },
      },
    });
    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: false },
      { surveyId: "survey-1", responseId: "response-1", finished: true },
    ]);
  });

  test("setAppearance while a survey is open sends survey.update", async () => {
    const harness = await setUp();
    await harness.run("setAppearance", { appearance: "dark" });
    expect(harness.messages("survey.update")).toEqual([]);

    await harness.run("track", { code: "checkout" });
    await harness.run("setAppearance", { appearance: "system" });

    expect(harness.messages("survey.update")).toEqual([
      { type: "survey.update", id: harness.showIdOf("survey-1"), appearance: "system" },
    ]);
    expect(harness.messages("survey.show")[0].props.appearance).toBe("dark");
  });

  test("logout and cleanup send survey.close for the open survey", async () => {
    const harness = await setUp();
    await harness.run("track", { code: "checkout" });
    const id = harness.showIdOf("survey-1");

    await harness.run("logout");
    expect(harness.messages("survey.close")).toEqual([{ type: "survey.close", id }]);

    await harness.run("track", { code: "checkout" });
    const cleanup = await harness.run("cleanup", { waitForOperations: true });
    expect(cleanup).toMatchObject({ ok: true });
    expect(harness.messages("survey.close")).toEqual([
      { type: "survey.close", id },
      { type: "survey.close", id: harness.showIdOf("survey-1") },
    ]);
  });
});

describe("cleanup", () => {
  /** Set up, with a track waiting on a hanging /user call and a setUserId queued behind it. */
  const withQueuedCommands = async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState({ surveys: [makeSurvey()] }) });
    harness.route(isUserRequest, () => "hang");
    harness.command("setUserId", { userId: "user-1" });
    await harness.advance(0);
    const trackId = harness.command("track", { code: "checkout" });
    const queuedId = harness.command("setUserId", { userId: "user-2" });
    await harness.advance(100);
    return { harness, trackId, queuedId };
  };

  test("without waitForOperations, drops the queued commands and logs out at once", async () => {
    const { harness, queuedId } = await withQueuedCommands();

    const cleanupId = harness.command("cleanup", { waitForOperations: false });
    await harness.advance(100);

    expect(harness.resultOf(cleanupId)).toMatchObject({ ok: true });
    expect(harness.resultOf(queuedId)).toMatchObject({ error: { code: "not_setup" } });
    expect(harness.logs("debug")).toContain("Logging out and cleaning user state");
  });

  test("with waitForOperations, the queued commands run first", async () => {
    const { harness, trackId, queuedId } = await withQueuedCommands();

    const cleanupId = harness.command("cleanup", { waitForOperations: true });
    await harness.advance(100);
    expect(harness.resultOf(cleanupId)).toBeUndefined();

    // The /user call times out after its tries; the track waits 5 s for it at most.
    await harness.advance(60_000);
    expect(harness.resultOf(trackId)).toMatchObject({ ok: true });
    expect(harness.resultOf(queuedId)).toMatchObject({ ok: true });
    expect(harness.resultOf(cleanupId)).toMatchObject({ ok: true });
  });
});

describe("stop", () => {
  test("closes the open survey, cancels every timer, and sends nothing more", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [makeSurvey()],
        expiresAt: new Date(Date.now() + 1000).toISOString(),
      }),
    });
    await harness.run("track", { code: "checkout" });
    const id = harness.showIdOf("survey-1");

    harness.receive({ type: "stop" });
    const sentAtStop = harness.sent.length;
    expect(harness.sent.at(-1)).toEqual({ type: "survey.close", id });

    // The 60 s checks would refresh the expired workspace state; after stop they never run.
    await harness.advance(10 * 60_000);
    harness.command("track", { code: "checkout" });
    harness.receive({ type: "survey.closed", id });
    await harness.settle();
    expect(harness.sent).toHaveLength(sentAtStop);
  });
});
