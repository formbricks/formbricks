import { PROTOCOL, type THost, type TSdkCore } from "@/bridge/types";
import {
  type TCheckResult,
  checkGlobals,
  checkHttp,
  checkPreferredLanguages,
  checkQueue,
  checkSavedAfterRemove,
  checkSavedAfterRestart,
  checkSurveys,
  checkTimers,
  checkUnknownMessages,
  writeRemoveProbe,
  writeStorage,
} from "@/conformance/checks";
import {
  ARM_CODES,
  RUN_CODES,
  type TArmedMode,
  TIMING,
  type TRunName,
  armedValue,
} from "@/conformance/protocol";
import { type TTimers, createSession } from "@/conformance/session";

/** SDK Core's own semver, from `package.json`. The fake reports it with a `-conformance` suffix. */
declare const __SDK_CORE_VERSION__: string;

type TMode = "normal" | TArmedMode;

// What a real SDK Core understands; anything else gets `unsupported`, as SDK Core answers it.
const COMMAND_NAMES = new Set([
  "setup",
  "setUserId",
  "setAttributes",
  "setLanguage",
  "setAppearance",
  "track",
  "setEmbeddedData",
  "clearEmbeddedData",
  "logout",
  "cleanup",
]);

const ARMED_MODES = Object.keys(ARM_CODES) as TArmedMode[];

const readArmedMode = (saved: string | null): TMode => {
  if (saved === null) return "normal";
  try {
    const next = (JSON.parse(saved) as { formbricksConformance?: { next?: unknown } }).formbricksConformance
      ?.next;
    return ARMED_MODES.find((mode) => mode === next) ?? "normal";
  } catch {
    return "normal";
  }
};

const findTimers = (scope: object): TTimers | null => {
  const { setTimeout: start, clearTimeout: cancel } = scope as {
    setTimeout?: unknown;
    clearTimeout?: unknown;
  };
  if (typeof start !== "function" || typeof cancel !== "function") return null;
  return { setTimeout: start as TTimers["setTimeout"], clearTimeout: cancel as TTimers["clearTimeout"] };
};

const stringField = (record: unknown, ...names: string[]): string | null => {
  if (typeof record !== "object" || record === null) return null;
  for (const name of names) {
    const value = (record as Record<string, unknown>)[name];
    if (typeof value === "string") return value;
  }
  return null;
};

const NO_TIMERS: TTimers = {
  setTimeout: () => {
    throw new Error("setTimeout is missing");
  },
  clearTimeout: () => undefined,
};

/**
 * The fake SDK Core. A shell loads it exactly like the real mobile build (global `formbricksSdkCore`,
 * `createSdkCore(host)`), and its test harness drives the runs in `README.md`. `scope` is the engine's
 * global object; tests pass a stand-in for a bare engine.
 */
export const createSdkCore = (host: THost, scope: object = globalThis): TSdkCore => {
  const timers = findTimers(scope);
  const session = createSession(timers ?? NO_TIMERS, (json) => {
    host.send(json);
  });

  let started = false;
  let mode: TMode = "normal";
  let saved: string | null = null;
  let platform: unknown = null;
  let startMessage: Record<string, unknown> = {};
  let appUrl: string | null = null;
  let workspaceId = "";
  let mismatchReported = false;
  const queued: string[] = [];

  const answerOk = (id: string): void => {
    session.send({ type: "command.result", id, ok: true });
  };

  /** Runs one set of checks, reporting each as it finishes, then the run's summary. */
  const run = async (
    name: TRunName,
    checks: (add: (result: TCheckResult) => void) => Promise<void> | void
  ): Promise<void> => {
    const passed: string[] = [];
    const failed: string[] = [];
    const add = (result: TCheckResult): void => {
      (result.ok ? passed : failed).push(result.check);
      session.report({ kind: "check", run: name, ...result });
    };
    if (timers) {
      try {
        await checks(add);
      } catch (error) {
        add({
          check: `${name}.error`,
          ok: false,
          message: `The run stopped: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    } else {
      add({ check: "baseline.timers", ok: false, message: "setTimeout or clearTimeout is missing" });
    }
    session.report({ kind: "run", run: name, ok: failed.length === 0, passed, failed });
  };

  const mainRun = async (add: (result: TCheckResult) => void): Promise<void> => {
    add(await checkTimers(timers ?? NO_TIMERS, session));
    add(checkGlobals(scope, platform));
    add(checkPreferredLanguages(startMessage));
    if (appUrl === null) {
      add({
        check: "setup",
        ok: false,
        message: `Call setup with an appUrl before track("${RUN_CODES.main}"): the HTTP checks need it`,
      });
    } else {
      for (const result of await checkHttp(session, appUrl)) add(result);
      add(await checkUnknownMessages(session, appUrl));
    }
    for (const result of await checkSurveys(session, appUrl ?? "", workspaceId)) add(result);
    writeStorage(session);
  };

  const runByCode = (code: string): Promise<void> | null => {
    switch (code) {
      case RUN_CODES.main:
        return run("main", mainRun);
      case RUN_CODES.restart:
        return run("restart", (add) => {
          for (const result of checkSavedAfterRestart(saved)) add(result);
          writeRemoveProbe(session);
        });
      case RUN_CODES.removed:
        return run("removed", (add) => {
          add(checkSavedAfterRemove(saved));
        });
      default:
        return null;
    }
  };

  /** Waits until no queued command arrived for a while, then checks what the shell let through. */
  const finishQueue = async (): Promise<void> => {
    await session.delay(TIMING.queueReadyDelayMs);
    session.send({ type: "ready", protocol: PROTOCOL, coreVersion: `${__SDK_CORE_VERSION__}-conformance` });
    let seen = -1;
    while (seen !== queued.length && !session.isStopped()) {
      seen = queued.length;
      await session.delay(TIMING.queueQuietMs);
    }
    await run("queue", (add) => {
      add(checkQueue(queued));
    });
    // The arm was for one start only.
    session.send({ type: "storage.remove" });
    mode = "normal";
  };

  const start = (message: Record<string, unknown>): void => {
    started = true;
    saved = typeof message.saved === "string" ? message.saved : null;
    platform = message.platform;
    startMessage = message;
    mode = readArmedMode(saved);

    switch (mode) {
      case "never-ready":
        return;
      case "protocol-mismatch":
        session.send({
          type: "ready",
          protocol: PROTOCOL + 1,
          coreVersion: `${__SDK_CORE_VERSION__}-conformance`,
        });
        return;
      case "queue":
        if (timers) {
          void finishQueue();
          return;
        }
        break;
      default:
    }
    session.send({ type: "ready", protocol: PROTOCOL, coreVersion: `${__SDK_CORE_VERSION__}-conformance` });
  };

  const command = (id: string, name: string, args: unknown): void => {
    if (mode === "protocol-mismatch") {
      if (!mismatchReported) {
        mismatchReported = true;
        void run("protocol-mismatch", (add) => {
          add({
            check: "protocol.mismatch",
            ok: false,
            message: `The shell sent "${name}" to a copy that answered protocol ${(PROTOCOL + 1).toString()}; it must refuse that copy`,
          });
        });
      }
      answerOk(id);
      return;
    }
    if (mode === "queue") {
      queued.push(name === "track" ? (stringField(args, "code") ?? "track") : name);
      answerOk(id);
      return;
    }
    if (!COMMAND_NAMES.has(name)) {
      session.send({
        type: "command.result",
        id,
        error: { code: "unsupported", message: `The conformance script doesn't know "${name}"` },
      });
      return;
    }
    if (name === "setup") {
      appUrl = stringField(args, "appUrl", "apiHost");
      workspaceId = stringField(args, "workspaceId", "environmentId") ?? "";
    }
    const code = name === "track" ? stringField(args, "code") : null;
    const armed = ARMED_MODES.find((armedMode) => ARM_CODES[armedMode] === code);
    if (armed) session.send({ type: "storage.save", value: armedValue(armed) });

    const running = code === null ? null : runByCode(code);
    if (running) {
      void running.then(() => {
        answerOk(id);
      });
      return;
    }
    answerOk(id);
  };

  const handle = (message: Record<string, unknown>): void => {
    if (message.type === "start") {
      if (!started) start(message);
      return;
    }
    if (!started || mode === "never-ready") return;

    switch (message.type) {
      case "stop":
        session.stop();
        return;
      case "command":
        if (typeof message.id === "string" && typeof message.name === "string") {
          command(message.id, message.name, message.args);
        }
        return;
      case "http.response":
        session.receiveHttpResponse(message);
        return;
      case "survey.closed":
      case "survey.failed":
        if (typeof message.id === "string") {
          session.recordSurveyEnd(message.id, { type: message.type, reason: message.reason });
        }
        return;
      default:
      // Everything else, known or not, is ignored, as a real SDK Core does.
    }
  };

  return {
    receive: (json: string): void => {
      if (session.isStopped()) return;
      let message: unknown;
      try {
        message = JSON.parse(json);
      } catch {
        return;
      }
      if (typeof message === "object" && message !== null && !Array.isArray(message)) {
        handle(message as Record<string, unknown>);
      }
    },
  };
};
