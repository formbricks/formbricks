import { afterEach, describe, expect, test, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { OPTIONAL_MESSAGES, type TStartMessage } from "@/bridge/types";
import { APP_URL, WORKSPACE_ID, makeSurvey, makeUserState, makeWorkspaceState } from "@/tests/fixtures";
import { createHarness } from "@/tests/harness";

/**
 * Compatibility with every released shell (spec "Testing Decisions" 4, ADR 0069). A shell stays in apps
 * for years while the server hands it the newest SDK Core, so SDK Core must never send a message the
 * shell didn't list.
 *
 * `src/tests/shell-starts/` holds the `start` message of each shell release, one file per release,
 * named `<platform>-<sdkVersion>.json`. Add a file when a shell release changes what it sends in
 * `start` (its `features` above all), and never edit or delete one after that release ships.
 */

const SHELL_STARTS_DIR = resolve(__dirname, "../tests/shell-starts");

// The protocol-1 messages as the spec froze them, copied rather than imported: a message added to the
// source's own list later must fail here, because no released shell knows it.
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

const MOBILE_PLATFORMS = ["ios", "android", "react-native", "flutter"];

const releasedShells = readdirSync(SHELL_STARTS_DIR)
  .filter((file) => file.endsWith(".json"))
  .sort((a, b) => a.localeCompare(b))
  .map((file) => ({
    file,
    start: JSON.parse(readFileSync(resolve(SHELL_STARTS_DIR, file), "utf8")) as TStartMessage,
  }));

/** The messages this shell understands: the protocol-1 set, plus each optional one whose feature it listed. */
const understoodBy = (start: TStartMessage): string[] => [
  ...PROTOCOL_1,
  ...Object.entries(OPTIONAL_MESSAGES)
    .filter(([, feature]) => start.features.includes(feature))
    .map(([type]) => type),
];

afterEach(() => {
  vi.useRealTimers();
});

describe("the committed start messages", () => {
  test("cover every mobile shell", () => {
    const platforms = new Set(releasedShells.map(({ start }) => start.platform));

    expect([...platforms].sort((a, b) => a.localeCompare(b))).toEqual(
      [...MOBILE_PLATFORMS].sort((a, b) => a.localeCompare(b))
    );
  });

  test.each(releasedShells)(
    "$file is a protocol-1 start message named after its release",
    ({ file, start }) => {
      expect(start.type).toBe("start");
      expect(start.protocol).toBe(1);
      expect(Array.isArray(start.features)).toBe(true);
      expect(file).toBe(`${start.platform}-${start.sdkVersion}.json`);
    }
  );
});

describe("SDK Core never sends a released shell a message it didn't list", () => {
  test.each(releasedShells)("$file", async ({ start }) => {
    const survey = makeSurvey({ id: "survey-1" });
    const harness = await createHarness({ build: "mobile" });
    harness.serve({ workspace: makeWorkspaceState({ surveys: [survey] }), user: makeUserState() });

    // Everything a shell can drive: setup, every command, a whole survey show, a refresh, a stop.
    harness.receive(start);
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    await harness.run("setAppearance", { appearance: "dark" });
    await harness.run("track", { code: "checkout" });
    const showId = harness.showIdOf("survey-1");
    await harness.run("setAppearance", { appearance: "light" });
    harness.receive({ type: "survey.displayCreated", id: showId });
    harness.receive({ type: "survey.responseCreated", id: showId, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id: showId, responseId: "response-1" });
    harness.receive({ type: "survey.closed", id: showId });
    await harness.run("setUserId", { userId: "user-1" });
    await harness.run("setAttributes", { attributes: { plan: "pro" } });
    await harness.run("setLanguage", { language: "de" });
    await harness.run("setEmbeddedData", { data: { source: "app" } });
    await harness.run("clearEmbeddedData", {});
    await harness.run("track", { code: "checkout" });
    await harness.run("logout");
    await harness.run("aCommandNoShellSends", {});
    await harness.advance(5 * 60_000);
    harness.receive({ type: "stop" });

    // The journey reached the messages a shell has to handle, so the check below means something.
    const sentTypes = new Set(harness.sent.map((message) => message.type));
    for (const type of [
      "ready",
      "http.request",
      "storage.save",
      "command.result",
      "survey.show",
      "survey.close",
    ]) {
      expect(sentTypes, type).toContain(type);
    }

    const understood = understoodBy(start);
    const unlisted = [...sentTypes].filter((type) => !understood.includes(type));
    expect(unlisted).toEqual([]);
  });
});
