import { afterEach, describe, expect, test, vi } from "vitest";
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

// The bridge's commands (spec section 3, ENG-7623), driven as a shell would.

afterEach(() => {
  vi.useRealTimers();
});

const SETUP_ARGS = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };

describe("commands", () => {
  test("a command made before setup (logout aside) is dropped with a warning and answered not_setup", async () => {
    const harness = await createHarness();
    harness.start();

    for (const name of ["setUserId", "setAttributes", "setLanguage", "track"]) {
      const result = await harness.run(name, {
        userId: "u",
        attributes: { a: "b" },
        language: "de",
        code: "c",
      });
      expect(result, name).toMatchObject({ error: { code: "not_setup" } });
    }
    expect(harness.logs("warn")).toHaveLength(4);
  });

  test("a command made while setup runs waits behind it", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "hang");
    harness.start();

    harness.command("setup", SETUP_ARGS);
    const trackId = harness.command("track", { code: "checkout" });
    await harness.advance(100);
    expect(harness.resultOf(trackId)).toBeUndefined();

    harness.respond(harness.requests(isEnvironmentRequest)[0].id, {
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
    // The Targeting list's 404 comes first; the environment request follows it.
    await harness.settle();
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

  test("setAttributes sends a boolean as its string, with the other keys, as the old JS Core did", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState(),
      user: makeUserState({ userId: "user-1" }, inMinutes(30)),
      setupArgs: { userId: "user-1" },
    });

    const result = await harness.run("setAttributes", { attributes: { plan: "pro", isPremium: true } });

    expect(result).toMatchObject({ ok: true });
    const body = JSON.parse(harness.requests(isUserRequest).at(-1)?.body ?? "") as {
      attributes: Record<string, unknown>;
    };
    expect(body.attributes).toEqual({ plan: "pro", isPremium: "true" });
  });

  test("a refused command is logged at error, so the default log level shows it", async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState() });

    await harness.run("setAttributes", { attributes: { plan: { nested: true } } });

    expect(harness.logs("error")).toEqual([expect.stringContaining("setAttributes needs `attributes`")]);
  });
});
