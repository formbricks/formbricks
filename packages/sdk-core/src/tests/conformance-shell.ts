import type { THost, TSdkCore, TToShell } from "@/bridge/types";
import { PATHS, RESULT_EVENT, RESULT_PREFIX, type TConformanceRecord } from "@/conformance/protocol";

/**
 * A reference mobile shell for the conformance script, written from the bridge rules (spec section 3,
 * section 5's origin check). It is what each SDK repo's shell must behave like. `TShellFaults` breaks
 * one rule at a time, so the tests can prove the matching check catches it.
 */

export interface TShellFaults {
  /** Adds `console` to the engine. */
  exposesConsole?: boolean;
  /** A lazy `setTimeout` that runs the callback at once. */
  syncTimers?: boolean;
  /** Skips the origin check. */
  answersOtherOrigin?: boolean;
  /** Passes header names on as the server sent them. */
  keepsHeaderCase?: boolean;
  /** Turns 4xx and 5xx into network errors. */
  networkErrorOnErrorStatus?: boolean;
  /** Stops handling messages after one it doesn't know. */
  crashesOnUnknownMessage?: boolean;
  /** Answers a close with both `survey.closed` and `survey.failed`. */
  sendsClosedAndFailed?: boolean;
  /** Opens a second survey instead of answering `busy`. */
  neverBusy?: boolean;
  /** Never clears its busy state. */
  staysBusy?: boolean;
  /** Applies one turn's storage messages in reverse. */
  reordersStorage?: boolean;
  ignoresRemove?: boolean;
  /** Keeps only this many characters of a saved value. */
  truncatesSavedTo?: number;
  /** Drops the newest call instead of the oldest when 100 wait. */
  keepsOldestInQueue?: boolean;
  /** Drops a waiting `setup` like any other call when 100 wait. */
  dropsSetupInQueue?: boolean;
  /** Runs a copy that answers `ready` with another protocol. */
  acceptsOtherProtocol?: boolean;
  /** Waits for `ready` forever instead of 10 s. */
  waitsForeverForReady?: boolean;
}

export interface TShellOptions {
  faults?: TShellFaults;
  /** The renderer fails to load, so every show ends as `failed` before the fake asks to close it. */
  rendererFails?: boolean;
  /** Sent as `start.preferredLanguages`; left out when undefined. Any value, so a test can send a bad one. */
  preferredLanguages?: unknown;
}

/** The device: what survives a restart. */
export interface TDevice {
  stored: string | null;
}

export type TEngineScope = Record<string, unknown>;

/** Loads SDK Core (here: the fake) into a fresh engine whose globals are `scope`. */
export type TEngine = (host: THost, scope: TEngineScope) => TSdkCore;

export type TCallResult = { ok: true } | { error: { code: string; message: string } };

export const APP_ORIGIN = "http://127.0.0.1:3000";
/** A second name for the same test server, so a shell without the origin check gets a real answer. */
export const OTHER_ORIGIN = "http://localhost:3000";

const READY_TIMEOUT_MS = 10_000;
const QUEUE_LIMIT = 100;

const originOf = (url: string): string => {
  const match = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)/i.exec(url);
  return match ? match[1].toLowerCase() : "";
};

type THttpRequest = Extract<TToShell, { type: "http.request" }>;
type THttpReply = { status: number; headers: Record<string, string>; body: string } | "network";

/** The harness's test server, as the README describes it. Both origins reach it. */
const testServer = (request: THttpRequest): THttpReply => {
  const origin = originOf(request.url);
  if (origin !== APP_ORIGIN && origin !== OTHER_ORIGIN) return "network";
  const path = request.url.slice(origin.length);
  if (request.method === "GET" && path === PATHS.config) {
    return {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ otherOrigin: OTHER_ORIGIN }),
    };
  }
  if (request.method === "POST" && path === PATHS.echo) {
    return {
      status: 201,
      headers: {
        "Content-Type": "application/json",
        "X-Conformance": request.headers["x-conformance"] ?? "",
      },
      body: request.body ?? "",
    };
  }
  return { status: 404, headers: { "Content-Type": "text/plain" }, body: "Not found" };
};

interface TPendingCall {
  id: string;
  name: string;
  args: unknown;
  resolve: (result: TCallResult) => void;
}

export interface TReferenceShell {
  /** The shell's public `setup`: it keeps `appUrl` for the origin check, then forwards it. */
  setup: (args: { appUrl: string; workspaceId: string }) => Promise<TCallResult>;
  /** Any other public method, as a command. */
  call: (name: string, args?: unknown) => Promise<TCallResult>;
  /** Every log line SDK Core sent, in order. */
  logs: { level: string; message: string }[];
  /** The payloads of the fake's `formbricks_conformance` events. */
  events: unknown[];
  /** The shell's own warnings (dropped calls, refused origins). */
  warnings: string[];
  /** The conformance records parsed from the log lines. */
  records: () => TConformanceRecord[];
}

/**
 * Starts the shell on `device`: loads SDK Core into a fresh engine and sends `start` at once, as a real
 * shell does on app launch. Messages from SDK Core are handled on a later turn, never inside `send`.
 */
export const startReferenceShell = (
  device: TDevice,
  engine: TEngine,
  { faults = {}, rendererFails = false, preferredLanguages }: TShellOptions = {}
): TReferenceShell => {
  const logs: { level: string; message: string }[] = [];
  const warnings: string[] = [];
  const events: unknown[] = [];
  const waiting: TPendingCall[] = [];
  const inFlight = new Map<string, TPendingCall>();
  let state: "loading" | "ready" | "broken" = "loading";
  let appUrl: string | null = null;
  let nextCallId = 0;
  let crashed = false;
  let openShow: string | null = null;
  let busy = false;
  let storageBuffer: (() => void)[] = [];

  const scope: TEngineScope = {
    setTimeout: faults.syncTimers
      ? (callback: () => void) => {
          callback();
          return 0;
        }
      : (callback: () => void, ms: number) => setTimeout(callback, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => {
      clearTimeout(id);
    },
  };
  if (faults.exposesConsole) scope.console = console;

  const toCore = (message: Record<string, unknown>): void => {
    void Promise.resolve().then(() => {
      core.receive(JSON.stringify(message));
    });
  };

  const sendCommand = (call: TPendingCall): void => {
    inFlight.set(call.id, call);
    toCore({ type: "command", id: call.id, name: call.name, args: call.args });
  };

  const breakDown = (reason: string): void => {
    state = "broken";
    warnings.push(reason);
    for (const call of waiting.splice(0)) {
      call.resolve({ error: { code: "not_setup", message: reason } });
    }
  };

  const applyStorage = (apply: () => void): void => {
    if (!faults.reordersStorage) {
      apply();
      return;
    }
    storageBuffer.push(apply);
    if (storageBuffer.length === 1) {
      setTimeout(() => {
        const buffered = storageBuffer;
        buffered.reverse();
        storageBuffer = [];
        for (const pending of buffered) pending();
      }, 0);
    }
  };

  const answerHttp = (request: THttpRequest): void => {
    if (!faults.answersOtherOrigin && (appUrl === null || originOf(request.url) !== originOf(appUrl))) {
      warnings.push(`Refused a request to another origin: ${request.url}`);
      toCore({ type: "http.response", id: request.id, error: "network" });
      return;
    }
    const reply = testServer(request);
    if (reply === "network" || (faults.networkErrorOnErrorStatus && reply.status >= 400)) {
      toCore({ type: "http.response", id: request.id, error: "network" });
      return;
    }
    const headers = Object.fromEntries(
      Object.entries(reply.headers).map(([name, value]) => [
        faults.keepsHeaderCase ? name : name.toLowerCase(),
        value,
      ])
    );
    toCore({ type: "http.response", id: request.id, status: reply.status, headers, body: reply.body });
  };

  const endShow = (id: string, type: "survey.closed" | "survey.failed", reason?: string): void => {
    if (openShow === id) openShow = null;
    if (!faults.staysBusy) busy = false;
    toCore(type === "survey.closed" ? { type, id } : { type, id, reason });
  };

  const show = (id: string): void => {
    if (busy && !faults.neverBusy) {
      toCore({ type: "survey.failed", id, reason: "busy" });
      return;
    }
    busy = true;
    openShow = id;
    if (rendererFails) {
      setTimeout(() => {
        if (openShow === id) endShow(id, "survey.failed", "load error");
      }, 200);
    }
  };

  const closeShow = (id: string): void => {
    if (openShow !== id) return;
    endShow(id, "survey.closed");
    if (faults.sendsClosedAndFailed) toCore({ type: "survey.failed", id, reason: "closed twice" });
  };

  const handleStorage = (message: Extract<TToShell, { type: "storage.save" | "storage.remove" }>): void => {
    if (message.type === "storage.remove") {
      if (!faults.ignoresRemove) {
        applyStorage(() => {
          device.stored = null;
        });
      }
      return;
    }
    applyStorage(() => {
      device.stored =
        faults.truncatesSavedTo === undefined
          ? message.value
          : message.value.slice(0, faults.truncatesSavedTo);
    });
  };

  const settleCall = (message: Extract<TToShell, { type: "command.result" }>): void => {
    const call = inFlight.get(message.id);
    if (!call) return;
    inFlight.delete(message.id);
    call.resolve("ok" in message ? { ok: true } : { error: message.error });
  };

  const handle = (message: TToShell): void => {
    switch (message.type) {
      case "ready":
        if (state !== "loading") return;
        if (message.protocol !== 1 && !faults.acceptsOtherProtocol) {
          toCore({ type: "stop" });
          breakDown(
            `Refused SDK Core ${message.coreVersion}: protocol ${message.protocol.toString()}, this shell speaks 1`
          );
          return;
        }
        state = "ready";
        for (const call of waiting.splice(0)) sendCommand(call);
        return;
      case "storage.save":
      case "storage.remove":
        handleStorage(message);
        return;
      case "http.request":
        answerHttp(message);
        return;
      case "command.result":
        settleCall(message);
        return;
      case "survey.show":
        show(message.id);
        return;
      case "survey.close":
        closeShow(message.id);
        return;
      case "survey.update":
        return;
      case "log":
        logs.push({ level: message.level, message: message.message });
        return;
      case "event":
        if (message.name === RESULT_EVENT) events.push(message.payload);
        return;
      default:
        if (faults.crashesOnUnknownMessage) crashed = true;
    }
  };

  const host: THost = {
    send: (json) => {
      void Promise.resolve().then(() => {
        if (!crashed) handle(JSON.parse(json) as TToShell);
      });
    },
  };
  const core = engine(host, scope);

  toCore({
    type: "start",
    protocol: 1,
    features: [],
    platform: "android",
    sdkVersion: "9.9.9",
    saved: device.stored,
    logLevel: "debug",
    debug: false,
    ...(preferredLanguages === undefined ? {} : { preferredLanguages }),
  });
  if (!faults.waitsForeverForReady) {
    setTimeout(() => {
      if (state === "loading") breakDown("SDK Core sent no ready within 10 s");
    }, READY_TIMEOUT_MS);
  }

  const call = (name: string, args: unknown = {}): Promise<TCallResult> =>
    new Promise((resolve) => {
      if (state === "broken") {
        resolve({ error: { code: "not_setup", message: "SDK Core didn't load" } });
        return;
      }
      nextCallId += 1;
      const pending: TPendingCall = { id: `call-${nextCallId.toString()}`, name, args, resolve };
      if (state === "ready") {
        sendCommand(pending);
        return;
      }
      if (waiting.length >= QUEUE_LIMIT) {
        if (faults.keepsOldestInQueue) {
          warnings.push(`Dropped "${name}": ${QUEUE_LIMIT.toString()} calls already wait for SDK Core`);
          resolve({ error: { code: "dropped", message: "queue full" } });
          return;
        }
        const oldest = faults.dropsSetupInQueue ? 0 : waiting.findIndex((queued) => queued.name !== "setup");
        const [dropped] = waiting.splice(Math.max(oldest, 0), 1);
        warnings.push(`Dropped "${dropped.name}": ${QUEUE_LIMIT.toString()} calls already wait for SDK Core`);
        dropped.resolve({ error: { code: "dropped", message: "queue full" } });
      }
      waiting.push(pending);
    });

  return {
    setup: (args) => {
      appUrl = args.appUrl;
      return call("setup", args);
    },
    call,
    logs,
    events,
    warnings,
    records: () =>
      logs
        .filter((line) => line.message.startsWith(RESULT_PREFIX))
        .map((line) => JSON.parse(line.message.slice(RESULT_PREFIX.length)) as TConformanceRecord),
  };
};
