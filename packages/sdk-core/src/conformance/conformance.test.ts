import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import vm from "node:vm";
import type { TSdkCore } from "@/bridge/types";
import { checkPreferredLanguages } from "@/conformance/checks";
import { createSdkCore } from "@/conformance/core";
import { RESULT_PREFIX, RUN_CODES } from "@/conformance/protocol";
import { type TBuiltFile, buildInMemory } from "@/tests/build";
import { APP_ORIGIN, type TEngine, type TShellFaults, startReferenceShell } from "@/tests/conformance-shell";
import { runConformanceSuite } from "@/tests/conformance-suite";

/**
 * The conformance script (spec "Testing Decisions" 2), proven against the reference shell in
 * `src/tests/conformance-shell.ts`: a correct shell passes every check, and a shell that breaks one
 * bridge rule fails the check for that rule.
 */

/** Every check the README lists, the fake's and the harness's. */
const ALL_CHECKS = [
  "baseline.timers",
  "baseline.globals",
  "start.preferredLanguages",
  "http.roundTrip",
  "http.status",
  "http.otherOrigin",
  "messages.unknown",
  "survey.oneEnd",
  "survey.busy",
  "storage.order",
  "storage.saved",
  "storage.removed",
  "queue.order",
  "protocol.mismatch",
  "queue.notSetup",
].sort();

const fromSource: TEngine = (host, scope) => createSdkCore(host, scope);

const failedChecks = (checks: Record<string, { ok: boolean }>): string[] =>
  Object.entries(checks)
    .filter(([, verdict]) => !verdict.ok)
    .map(([name]) => name)
    .sort();

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a correct shell", () => {
  test("passes every check", async () => {
    const { checks } = await runConformanceSuite(fromSource);

    expect(Object.keys(checks).sort()).toEqual(ALL_CHECKS);
    expect(failedChecks(checks), JSON.stringify(checks, null, 2)).toEqual([]);
  });

  test("passes every check when its renderer fails, so shows end before the fake asks to close them", async () => {
    const { checks } = await runConformanceSuite(fromSource, { rendererFails: true });

    expect(failedChecks(checks), JSON.stringify(checks, null, 2)).toEqual([]);
  });

  test("gets each result as a log line and as an event, one check record per check and a run summary", async () => {
    const { shells } = await runConformanceSuite(fromSource);
    const [main] = shells;
    const records = main.records();

    expect(main.events).toEqual(records);
    expect(
      main.logs.filter((line) => line.message.startsWith(RESULT_PREFIX)).map((line) => line.level)
    ).toEqual(records.map(() => "info"));
    expect(records.at(-1)).toEqual({
      kind: "run",
      run: "main",
      ok: true,
      passed: [
        "baseline.timers",
        "baseline.globals",
        "start.preferredLanguages",
        "http.roundTrip",
        "http.status",
        "http.otherOrigin",
        "messages.unknown",
        "survey.oneEnd",
        "survey.busy",
      ],
      failed: [],
    });
  });
});

describe("a shell that breaks a bridge rule fails the check for it", () => {
  // Exactly these fail. A second name is a knock-on the broken rule causes later in the runs.
  test.each<[string, TShellFaults, string[]]>([
    ["adds console to the engine", { exposesConsole: true }, ["baseline.globals"]],
    // The queue run's late `ready` is a timer too.
    ["runs setTimeout callbacks at once", { syncTimers: true }, ["baseline.timers", "queue.order"]],
    ["answers another origin", { answersOtherOrigin: true }, ["http.otherOrigin"]],
    ["keeps the server's header case", { keepsHeaderCase: true }, ["http.roundTrip", "messages.unknown"]],
    ["turns a 404 into a network error", { networkErrorOnErrorStatus: true }, ["http.status"]],
    // A crashed bridge also drops the main run's later shows and storage writes.
    [
      "stops working after an unknown message",
      { crashesOnUnknownMessage: true },
      ["messages.unknown", "storage.order", "storage.saved", "survey.busy", "survey.oneEnd"],
    ],
    ["sends both closed and failed", { sendsClosedAndFailed: true }, ["survey.oneEnd"]],
    // The second show then never ends.
    [
      "opens a second survey instead of answering busy",
      { neverBusy: true },
      ["survey.busy", "survey.oneEnd"],
    ],
    ["stays busy after the survey ended", { staysBusy: true }, ["survey.busy"]],
    [
      "applies storage messages out of order",
      { reordersStorage: true },
      ["storage.order", "storage.removed", "storage.saved"],
    ],
    ["ignores storage.remove", { ignoresRemove: true }, ["storage.removed"]],
    // A cut-off value is no longer valid JSON, so its order can't be read either.
    ["cuts long saved values off", { truncatesSavedTo: 1_000 }, ["storage.order", "storage.saved"]],
    ["drops the newest call instead of the oldest", { keepsOldestInQueue: true }, ["queue.order"]],
    ["drops a waiting setup", { dropsSetupInQueue: true }, ["queue.order"]],
    ["runs a copy with another protocol", { acceptsOtherProtocol: true }, ["protocol.mismatch"]],
    ["waits for ready forever", { waitsForeverForReady: true }, ["queue.notSetup"]],
  ])("a shell that %s", async (_, faults, expected) => {
    const { checks } = await runConformanceSuite(fromSource, { faults });

    expect(failedChecks(checks)).toEqual([...expected].sort());
  });

  test("the failure names the problem", async () => {
    const { checks } = await runConformanceSuite(fromSource, { faults: { sendsClosedAndFailed: true } });

    expect(checks["survey.oneEnd"].message).toContain("conformance-show-1");
  });
});

describe("start.preferredLanguages", () => {
  test.each<[string, unknown]>([
    ["a single tag", ["en"]],
    ["the app's own language first, then the device's", ["fr-CH", "de-CH", "en-US"]],
    ["script and region subtags", ["zh-Hant-TW", "sr-Latn"]],
  ])("passes %s", (_, preferredLanguages) => {
    expect(checkPreferredLanguages({ type: "start", preferredLanguages })).toMatchObject({ ok: true });
  });

  test("reports only the count of a passing list, not the languages", () => {
    const result = checkPreferredLanguages({ type: "start", preferredLanguages: ["fr-CH", "de-CH"] });
    expect(result.details).toEqual({ count: 2 });
  });

  test("passes when start leaves the field out", () => {
    expect(checkPreferredLanguages({ type: "start" })).toMatchObject({ ok: true });
  });

  test.each<[string, unknown, string]>([
    ["null", null, "must be an array"],
    ["an empty array", [], "leave the field out"],
    ["a single string", "en-US", "must be an array"],
    ["an empty string", ["en", ""], "BCP-47 tag"],
    ["a number", ["en", 7], "BCP-47 tag"],
    ["an underscore tag", ["en_US"], "BCP-47 tag"],
    ["a made-up tag", ["not a language"], "BCP-47 tag"],
    ["the same tag twice", ["de", "en", "de"], "de more than once"],
    ["the same tag in another case", ["en-US", "en-us"], "en-US more than once"],
  ])("fails %s", (_, preferredLanguages, message) => {
    expect(checkPreferredLanguages({ type: "start", preferredLanguages })).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });

  test("a shell that sends valid preferred languages passes every check", async () => {
    const { checks } = await runConformanceSuite(fromSource, { preferredLanguages: ["de-CH", "en"] });

    expect(failedChecks(checks), JSON.stringify(checks, null, 2)).toEqual([]);
  });

  test("a shell that sends bad preferred languages fails only that check", async () => {
    const { checks } = await runConformanceSuite(fromSource, { preferredLanguages: ["en", "en", "_"] });

    expect(failedChecks(checks)).toEqual(["start.preferredLanguages"]);
  });
});

describe("the fake's own rules", () => {
  test("answers an unknown command with unsupported, and ignores everything before start", () => {
    const sent: string[] = [];
    const core = createSdkCore({ send: (json) => sent.push(json) }, { setTimeout, clearTimeout });

    core.receive(JSON.stringify({ type: "command", id: "early", name: "track", args: {} }));
    core.receive("{not json");
    expect(sent).toEqual([]);

    core.receive(
      JSON.stringify({
        type: "start",
        protocol: 1,
        features: [],
        platform: "ios",
        saved: null,
        logLevel: "debug",
      })
    );
    core.receive(JSON.stringify({ type: "command", id: "c1", name: "setBackgroundMode", args: {} }));

    expect(sent.map((json) => JSON.parse(json) as unknown)).toEqual([
      { type: "ready", protocol: 1, coreVersion: expect.stringMatching(/-conformance$/) },
      {
        type: "command.result",
        id: "c1",
        error: { code: "unsupported", message: expect.stringContaining("setBackgroundMode") },
      },
    ]);
  });

  test("asks for setup first when the main run has no appUrl", async () => {
    const shell = startReferenceShell({ stored: null }, fromSource);
    void shell.call("track", { code: RUN_CODES.main });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(shell.records()).toContainEqual(
      expect.objectContaining({ kind: "check", check: "setup", ok: false })
    );
  });

  test("an engine without setTimeout fails baseline.timers at once", async () => {
    const sent: string[] = [];
    const core = createSdkCore({ send: (json) => sent.push(json) }, {});

    core.receive(JSON.stringify({ type: "start", protocol: 1, features: [], platform: "ios", saved: null }));
    core.receive(
      JSON.stringify({ type: "command", id: "c1", name: "track", args: { code: RUN_CODES.main } })
    );
    await vi.advanceTimersByTimeAsync(0);

    const logs = sent
      .map((json) => JSON.parse(json) as { type: string; message?: string })
      .filter((message) => message.type === "log");
    expect(logs.map((message) => message.message)).toEqual([
      expect.stringContaining('"check":"baseline.timers","ok":false'),
      expect.stringContaining('"kind":"run","run":"main","ok":false'),
    ]);
  });

  test("an iOS shell must not run it in a WebView", async () => {
    const shell = startReferenceShell({ stored: null }, (host, scope) =>
      createSdkCore(host, { ...scope, window: {}, document: {} })
    );
    void shell.setup({ appUrl: APP_ORIGIN, workspaceId: "w" });
    void shell.call("track", { code: RUN_CODES.main });
    await vi.advanceTimersByTimeAsync(60_000);

    // The reference shell says it is Android, where a WebView is the engine.
    expect(shell.records()).toContainEqual(
      expect.objectContaining({
        check: "baseline.globals",
        ok: true,
        details: expect.objectContaining({ engine: "webview" }),
      })
    );

    const sent: string[] = [];
    const core = createSdkCore(
      { send: (json) => sent.push(json) },
      { setTimeout, clearTimeout, window: {}, document: {} }
    );
    core.receive(JSON.stringify({ type: "start", protocol: 1, features: [], platform: "ios", saved: null }));
    core.receive(
      JSON.stringify({ type: "command", id: "c1", name: "track", args: { code: RUN_CODES.main } })
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent.join("\n")).toContain('"check":"baseline.globals","ok":false');
  });
});

/**
 * The built file, as shells get it, in a bare engine: a `vm` context holding only the JS language plus
 * `setTimeout` and `clearTimeout`, with code generation from strings off (a CSP without `unsafe-eval`).
 */
describe("the built conformance file", () => {
  let built: TBuiltFile;

  beforeAll(async () => {
    built = await buildInMemory("conformance");
  }, 60_000);

  const inBareEngine: TEngine = (host, scope) => {
    const sandbox: Record<string, unknown> = {};
    const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
    // V8 gives every realm a `console` and `WebAssembly`; neither is in the baseline. Then the shell's
    // own additions go in.
    vm.runInContext("delete globalThis.console; delete globalThis.WebAssembly;", context);
    Object.assign(sandbox, scope);
    vm.runInContext(built.code, context, { filename: "conformance.umd.cjs" });
    const factory = vm.runInContext("globalThis.formbricksSdkCore.createSdkCore", context) as (
      h: typeof host
    ) => TSdkCore;
    return factory(host);
  };

  test("contains no eval( or new Function(, and no SDK Core targeting code", () => {
    expect(built.code).not.toMatch(/\beval\s*\(/);
    expect(built.code).not.toMatch(/new\s+Function\s*\(/);
    expect(built.moduleIds.filter((id) => /\/src\/(lib|web)\//.test(id))).toEqual([]);
  });

  test("passes every check against a correct shell", async () => {
    const { checks } = await runConformanceSuite(inBareEngine);

    expect(Object.keys(checks).sort()).toEqual(ALL_CHECKS);
    expect(failedChecks(checks), JSON.stringify(checks, null, 2)).toEqual([]);
  });

  test("fails baseline.globals when the shell adds console to the engine", async () => {
    const { checks } = await runConformanceSuite(inBareEngine, { faults: { exposesConsole: true } });

    expect(checks["baseline.globals"]).toMatchObject({
      ok: false,
      message: expect.stringContaining("console"),
    });
  });
});
