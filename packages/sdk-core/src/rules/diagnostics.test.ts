import { afterEach, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PACKAGE_ROOT } from "@/tests/build";
import {
  APP_URL,
  WORKSPACE_ID,
  environmentBody,
  inMinutes,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
  userBody,
} from "@/tests/fixtures";
import { createHarness, isEnvironmentRequest, isUserRequest } from "@/tests/harness";

/*
 * Spec "Testing Decisions" 6 (ENG-7623 #11 and #16): the environment request names the platform and SDK
 * Core's version, and network log lines say `method url → status` at debug, never a body. The shell's
 * own `info` line after `ready` is the shells' to test.
 */

afterEach(() => {
  vi.useRealTimers();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };
const { version } = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, "package.json"), "utf8")) as {
  version: string;
};
const ENVIRONMENT_URL = `${APP_URL}/api/v1/client/${WORKSPACE_ID}/environment`;

describe("the environment request", () => {
  test.each(["web-shell", "ios", "android", "react-native", "flutter"] as const)(
    "carries ?sdk=%s&core=<SDK Core's version>",
    async (platform) => {
      const harness = await createHarness();
      harness.serve({ workspace: makeWorkspaceState() });
      harness.start({ platform });

      await harness.run("setup", SETUP);

      expect(harness.requests(isEnvironmentRequest)[0].url).toBe(
        `${ENVIRONMENT_URL}?sdk=${platform}&core=${version}`
      );
    }
  );

  test("the 60 s check's refresh carries them too; /user doesn't", async () => {
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState({ expiresAt: inMinutes(0.5) }),
      user: makeUserState({ userId: "user-1" }, inMinutes(30)),
    });
    harness.start({ platform: "android" });
    await harness.run("setup", { ...SETUP, userId: "user-1" });

    await harness.advance(60_000);

    const urls = harness.requests(isEnvironmentRequest).map((request) => request.url);
    expect(urls).toEqual([
      `${ENVIRONMENT_URL}?sdk=android&core=${version}`,
      `${ENVIRONMENT_URL}?sdk=android&core=${version}`,
    ]);
    expect(harness.requests(isUserRequest)[0].url).toBe(`${APP_URL}/api/v2/client/${WORKSPACE_ID}/user`);
  });
});

describe("network log lines", () => {
  test("say method, URL and status at debug, and the outcome of a failed call", async () => {
    const harness = await createHarness();
    let call = 0;
    harness.route(isEnvironmentRequest, () => {
      call += 1;
      if (call === 1) return "network";
      if (call === 2) return { status: 503, body: "{}" };
      return { status: 200, body: environmentBody(makeWorkspaceState()) };
    });
    harness.start();

    await harness.run("setup", SETUP);

    const url = `${ENVIRONMENT_URL}?sdk=ios&core=${version}`;
    expect(harness.logs("debug").filter((line) => line.includes("→"))).toEqual([
      `GET ${APP_URL}/api/v2/client/${WORKSPACE_ID}/targeting?sdk=ios&core=${version} → 404`,
      `GET ${url} → network error`,
      `GET ${url} → 503`,
      `GET ${url} → 200`,
    ]);
  });

  test("a timeout says so", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "hang");
    harness.start();

    harness.command("setup", SETUP);
    await harness.advance(10_000);

    expect(harness.logs("debug")).toContain(`GET ${ENVIRONMENT_URL}?sdk=ios&core=${version} → timeout`);
  });

  test("no log line holds a request or a response body, at any level", async () => {
    const harness = await createHarness();
    const workspaceBody = environmentBody(
      makeWorkspaceState({ surveys: [makeSurvey({ welcomeCard: { headline: "secret-survey-text" } })] })
    );
    harness.route(isEnvironmentRequest, () => ({ status: 200, body: workspaceBody }));
    const userResponse = userBody(
      makeUserState({ userId: "user-1", contactId: "secret-contact" }, inMinutes(30))
    );
    harness.route(isUserRequest, () => ({ status: 200, body: userResponse }));
    harness.start({ logLevel: "debug" });

    await harness.run("setup", SETUP);
    await harness.run("setUserId", { userId: "user-1" });
    await harness.run("setAttributes", { attributes: { email: "secret@example.com" } });
    harness.route(isUserRequest, () => ({ status: 500, body: JSON.stringify({ secret: "server-detail" }) }));
    await harness.run("setAttributes", { attributes: { email: "other-secret@example.com" } }, 60_000);

    const bodies = [
      workspaceBody,
      userResponse,
      ...harness.requests().flatMap((request) => (request.body ? [request.body] : [])),
    ];
    const lines = harness.logs();
    expect(lines.some((line) => line.includes("→"))).toBe(true);
    for (const line of lines) {
      for (const body of bodies) expect(line).not.toContain(body);
      for (const secret of ["secret-survey-text", "secret-contact", "secret@example.com", "server-detail"]) {
        expect(line).not.toContain(secret);
      }
    }
  });
});

describe("server text never reaches a log line", () => {
  /** A unique marker inside every error body and server message; no log line may hold any of it. */
  const MARKER = "server-text-7f3a";
  const errorBody = (code: string): string =>
    JSON.stringify({ code, message: `${MARKER} message`, details: { field: `${MARKER} detail` } });

  const expectNoServerText = (lines: string[]): void => {
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toContain(MARKER);
  };

  test.each([
    ["a 403 on first setup", 403, "forbidden", "Authorization error"],
    ["a 400 on first setup", 400, "bad_request", "Error during first setup"],
  ])("%s logs its status, not the server's message", async (_name, status, code, fixedText) => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => ({ status, body: errorBody(code) }));
    harness.start({ logLevel: "debug" });

    await harness.run("setup", SETUP);

    expectNoServerText(harness.logs());
    expect(harness.logs("error").some((line) => line.includes(fixedText))).toBe(true);
    expect(harness.logs("error").some((line) => line.includes(status.toString()))).toBe(true);
  });

  test("a failed workspace refresh logs its status, not the server's message", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ expiresAt: inMinutes(0.5) }) });
    harness.start({ logLevel: "debug" });
    await harness.run("setup", SETUP);
    harness.route(isEnvironmentRequest, () => ({ status: 400, body: errorBody("bad_request") }));

    await harness.advance(60_000);

    expectNoServerText(harness.logs());
    expect(harness.logs("error").some((line) => line.includes("400"))).toBe(true);
  });

  test("a rejected /user call logs its status, not the server's message", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.route(isUserRequest, () => ({ status: 400, body: errorBody("bad_request") }));
    harness.start({ logLevel: "debug" });
    await harness.run("setup", SETUP);

    await harness.run("setUserId", { userId: "user-1" }, 60_000);
    await harness.advance(10_000);

    expectNoServerText(harness.logs());
    expect(harness.logs("error").some((line) => line.includes("400"))).toBe(true);
  });

  // The one exception: the /user notes are written for the app's developer (keys, types, limits), so
  // they are logged as the old JS Core logged them.
  test("the /user call's `errors` show at error and its `messages` at debug, as the server wrote them", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(30)), {
        errors: ["Skipped creating attribute(s) with invalid key(s): 1x"],
        messages: ["Created new attribute 'age' with type 'number'"],
      }),
    }));
    harness.start({ logLevel: "debug" });
    await harness.run("setup", SETUP);

    await harness.run("setUserId", { userId: "user-1" }, 60_000);
    await harness.advance(10_000);

    expect(harness.logs("error")).toContain(
      "User update error: Skipped creating attribute(s) with invalid key(s): 1x"
    );
    expect(harness.logs("debug")).toContain(
      "User update message: Created new attribute 'age' with type 'number'"
    );
  });
});
