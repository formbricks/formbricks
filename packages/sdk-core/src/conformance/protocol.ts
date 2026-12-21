/**
 * The conformance protocol: what a shell's test harness does to drive the fake SDK Core, and how the fake
 * reports back. `README.md` next to this file explains it for the SDK repos; keep the two in step.
 */

/** Every result line the fake sends as a `log` starts with this, followed by one JSON record. */
export const RESULT_PREFIX = "[formbricks-conformance] ";

/** The same records also go out as an `event` with this name. Shells that drop events still get the logs. */
export const RESULT_EVENT = "formbricks_conformance";

/** A run is started by `track(code)`; the fake answers the command once the run's checks are done. */
export const RUN_CODES = {
  main: "conformance:main",
  restart: "conformance:restart",
  removed: "conformance:removed",
} as const;

export type TRunName = keyof typeof RUN_CODES | "queue" | "protocol-mismatch";

/**
 * `track(code)` with one of these saves a marker, so the next start behaves as that mode. Arming goes
 * through storage because nothing else reaches SDK Core before `ready`.
 */
export const ARM_CODES = {
  queue: "conformance:arm:queue",
  "protocol-mismatch": "conformance:arm:protocol-mismatch",
  "never-ready": "conformance:arm:never-ready",
} as const;

export type TArmedMode = keyof typeof ARM_CODES;

/** In the queue run the harness calls `setup`, then `track(queueCode(n))` for n = 1…QUEUE_CALLS, before `ready`. */
export const QUEUE_CALLS = 105;
/**
 * The shell keeps at most this many calls before `ready` and drops the oldest that isn't a `setup`
 * (ENG-7623 #7): SDK Core refuses every other call until a setup has run.
 */
export const QUEUE_LIMIT = 100;
export const QUEUE_CODE_PREFIX = "conformance:queue:";
export const queueCode = (n: number): string => `${QUEUE_CODE_PREFIX}${n.toString()}`;

/** The paths the harness's test server answers, on `appUrl` (and on `otherOrigin` for `ECHO`). */
export const PATHS = {
  config: "/conformance/config",
  echo: "/conformance/echo",
  missing: "/conformance/missing",
} as const;

/** The request header the server copies into its response, and the status it answers the echo with. */
export const ECHO_HEADER = "x-conformance";
export const ECHO_STATUS = 201;

/**
 * Text that breaks naive shells: quotes, a backslash, a newline, U+2028 (a line break inside a string
 * literal for engines before ES2019, so it catches a shell that pastes JSON into script source),
 * non-Latin letters and an emoji (a surrogate pair).
 */
export const TRICKY_TEXT = 'quote " backslash \\ newline \n separator \u2028 umlaut ü check ✓ emoji 😀';

/** Sizes real saved data reaches, so a shell that cuts long values off fails. */
const SAVED_PADDING = "x".repeat(32_000);

/** What the main run saves, in this order, in one turn: save 1, remove, save 2, save 3. */
export const savedValue = (seq: number): string =>
  JSON.stringify({ formbricksConformance: { seq, text: TRICKY_TEXT, padding: SAVED_PADDING } });

/** Saved by the restart run right before `storage.remove`; the next start must not see it. */
export const REMOVE_PROBE = JSON.stringify({ formbricksConformance: { seq: 4, mustBeRemoved: true } });

export const armedValue = (mode: TArmedMode): string =>
  JSON.stringify({ formbricksConformance: { next: mode } });

/** The fake waits this long. They're generous, so a slow emulator doesn't fail a correct shell. */
export const TIMING = {
  /** For any `http.response`: the same 10 s SDK Core gives a request. */
  httpAnswerMs: 10_000,
  /** For `survey.failed {reason: "busy"}` on the second show. */
  busyAnswerMs: 5_000,
  /** How long a show stays open before the fake asks the shell to close it. */
  showOpenMs: 1_000,
  /** For the one `survey.closed` or `survey.failed` after `survey.close`. */
  showEndMs: 10_000,
  /** After a show ended, how long the fake keeps listening for a second end. */
  graceMs: 1_000,
  /** In the queue run, how long `ready` waits, so the harness's calls queue up in the shell. */
  queueReadyDelayMs: 2_000,
  /** In the queue run, the check runs once no command arrived for this long. */
  queueQuietMs: 2_000,
} as const;

/**
 * Every check, in the order the runs report them. The last two are decided by the harness, which sees
 * the shell's public API; the fake can't report from a copy the shell refused or never got going. A
 * check whose result never arrives counts as failed.
 */
export const CHECKS = [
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
] as const;

/** One check's outcome. `details` holds what the fake saw, for the failure message. */
export interface TCheckRecord {
  kind: "check";
  run: TRunName;
  check: string;
  ok: boolean;
  message: string;
  details?: Record<string, unknown>;
}

/** Sent after each run's last check. */
export interface TRunRecord {
  kind: "run";
  run: TRunName;
  ok: boolean;
  passed: string[];
  failed: string[];
}

export type TConformanceRecord = TCheckRecord | TRunRecord;
