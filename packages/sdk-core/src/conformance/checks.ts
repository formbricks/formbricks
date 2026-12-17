import type { TSurveyProps } from "@/bridge/types";
import {
  ECHO_HEADER,
  ECHO_STATUS,
  PATHS,
  QUEUE_CALLS,
  QUEUE_LIMIT,
  REMOVE_PROBE,
  TIMING,
  TRICKY_TEXT,
  queueCode,
  savedValue,
} from "@/conformance/protocol";
import type { THttpAnswer, TSession, TSurveyEnd, TTimers } from "@/conformance/session";

/** One check's outcome, before the run name is added. */
export interface TCheckResult {
  check: string;
  ok: boolean;
  message: string;
  details?: Record<string, unknown>;
}

const pass = (check: string, message: string, details?: Record<string, unknown>): TCheckResult => ({
  check,
  ok: true,
  message,
  details,
});

const fail = (check: string, message: string, details?: Record<string, unknown>): TCheckResult => ({
  check,
  ok: false,
  message,
  details,
});

// ---------------------------------------------------------------------------------------------------
// Runtime baseline (ENG-7623 #3): the JS language plus `setTimeout`/`clearTimeout`, nothing else.
// ---------------------------------------------------------------------------------------------------

/** The same list `oxlint.config.ts` keeps out of SDK Core's sources, plus what Node would leak. */
const OUTSIDE_THE_BASELINE = [
  "window",
  "self",
  "document",
  "navigator",
  "location",
  "localStorage",
  "sessionStorage",
  "fetch",
  "XMLHttpRequest",
  "URL",
  "URLSearchParams",
  "crypto",
  "console",
  "setInterval",
  "clearInterval",
  "setImmediate",
  "queueMicrotask",
  "structuredClone",
  "TextEncoder",
  "TextDecoder",
  "process",
  "require",
  "Buffer",
];

export const checkTimers = async (timers: TTimers, session: TSession): Promise<TCheckResult> => {
  const { setTimeout: startTimer, clearTimeout: cancelTimer } = timers;
  const fired: string[] = [];
  startTimer(() => fired.push("30 ms"), 30);
  startTimer(() => fired.push("0 ms"), 0);
  startTimer(() => fired.push("10 ms"), 10);
  cancelTimer(startTimer(() => fired.push("cleared"), 20));
  const firedAtOnce = [...fired];

  await session.delay(150);

  const expected = ["0 ms", "10 ms", "30 ms"];
  if (firedAtOnce.length > 0) {
    return fail("baseline.timers", "setTimeout ran its callback at once; it must run on a later turn", {
      firedAtOnce,
    });
  }
  if (fired.join() !== expected.join()) {
    return fail(
      "baseline.timers",
      "Timers fired in the wrong order, too early, not at all, or a cleared one fired anyway",
      { fired, expected }
    );
  }
  return pass("baseline.timers", "setTimeout fires in delay order on a later turn, and clearTimeout cancels");
};

/**
 * In a bare engine (JavaScriptCore on iOS) nothing past the baseline may exist: a shell that adds a
 * `console` or a `fetch` lets SDK Core come to rely on it on one platform only. A hidden WebView is a
 * browser, so its globals come with the engine; there the check lists them and the shell's own CSP
 * `default-src 'none'` keeps the network shut.
 */
export const checkGlobals = (scope: object, platform: unknown): TCheckResult => {
  const present = OUTSIDE_THE_BASELINE.filter((name) => name in scope);
  const isWebView = "document" in scope && "window" in scope;

  if (platform === "ios" && isWebView) {
    return fail("baseline.globals", "The iOS shell must run SDK Core in JavaScriptCore, not a WebView", {
      present,
    });
  }
  if (isWebView) {
    return pass("baseline.globals", "WebView engine: browser globals come with it", {
      engine: "webview",
      present,
    });
  }
  if (present.length > 0) {
    return fail(
      "baseline.globals",
      `The engine exposes ${present.join(", ")}; only setTimeout and clearTimeout may be added`,
      { engine: "bare", present }
    );
  }
  return pass("baseline.globals", "Only setTimeout and clearTimeout are added to the engine", {
    engine: "bare",
  });
};

// ---------------------------------------------------------------------------------------------------
// The `start` message (ENG-1287): the device's preferred languages, raw BCP-47 tags.
// ---------------------------------------------------------------------------------------------------

/** The canonical spelling of `tag`, or `null` when `Intl` rejects it. */
const canonicalTag = (tag: string): string | null => {
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return null;
  }
};

/**
 * `start.preferredLanguages` is optional: a shell leaves it out when it has no languages, so an empty
 * list fails. When it is there, it must be a list of BCP-47 tags `Intl` accepts, each once (`en-us` and
 * `en-US` are the same tag).
 */
export const checkPreferredLanguages = (start: Record<string, unknown>): TCheckResult => {
  const check = "start.preferredLanguages";
  if (!("preferredLanguages" in start)) return pass(check, "start has no preferredLanguages");

  const languages = start.preferredLanguages;
  if (!Array.isArray(languages)) {
    return fail(check, "start.preferredLanguages must be an array of language tags, or left out", {
      preferredLanguages: languages,
    });
  }
  if (languages.length === 0) {
    return fail(check, "start.preferredLanguages is empty; leave the field out when there are no languages");
  }
  const entries: readonly unknown[] = languages;
  const canonical: string[] = [];
  const invalid: unknown[] = [];
  for (const tag of entries) {
    const canonicalSpelling = typeof tag === "string" && tag !== "" ? canonicalTag(tag) : null;
    if (canonicalSpelling === null) invalid.push(tag);
    else canonical.push(canonicalSpelling);
  }
  if (invalid.length > 0) {
    return fail(check, "Every entry of start.preferredLanguages must be a BCP-47 tag Intl accepts", {
      preferredLanguages: languages,
      invalid,
    });
  }
  const duplicates = canonical.filter((tag, index) => canonical.indexOf(tag) !== index);
  if (duplicates.length > 0) {
    return fail(
      check,
      `start.preferredLanguages lists ${[...new Set(duplicates)].join(", ")} more than once`,
      {
        preferredLanguages: languages,
      }
    );
  }
  return pass(check, "start.preferredLanguages is a list of distinct BCP-47 tags", {
    preferredLanguages: languages,
  });
};

// ---------------------------------------------------------------------------------------------------
// HTTP (ENG-7623 #5, spec section 5 "Origin check").
// ---------------------------------------------------------------------------------------------------

const describeAnswer = (answer: THttpAnswer): Record<string, unknown> => {
  switch (answer.kind) {
    case "response":
      return {
        answer: "response",
        status: answer.status,
        headers: answer.headers,
        bodyLength: answer.body.length,
      };
    case "malformed":
      return { answer: "malformed", message: answer.message };
    default:
      return { answer: answer.kind };
  }
};

const joinUrl = (base: string, path: string): string => {
  let trimmed = base;
  while (trimmed.endsWith("/")) trimmed = trimmed.slice(0, -1);
  return `${trimmed}${path}`;
};

const ECHO_BODY = JSON.stringify({ text: TRICKY_TEXT });

const echoRequest = (origin: string, headerValue: string) => ({
  method: "POST" as const,
  url: joinUrl(origin, PATHS.echo),
  headers: { "content-type": "application/json", [ECHO_HEADER]: headerValue },
  body: ECHO_BODY,
});

/** A correct echo: the status, the request header copied back under a lower-case name, the body unchanged. */
const echoProblem = (answer: THttpAnswer, headerValue: string): string | null => {
  if (answer.kind !== "response") return `expected a response, got ${answer.kind}`;
  if (answer.status !== ECHO_STATUS) return `expected status ${ECHO_STATUS.toString()}`;
  const upperCase = Object.keys(answer.headers).filter((name) => name !== name.toLowerCase());
  if (upperCase.length > 0) return `header names must be lower-case: ${upperCase.join(", ")}`;
  if (answer.headers[ECHO_HEADER] !== headerValue) {
    return `the server didn't get the "${ECHO_HEADER}" request header, or its answer lost it`;
  }
  if (answer.body !== ECHO_BODY) return "the body came back changed; it must be the raw text";
  return null;
};

const findOtherOrigin = async (session: TSession, appUrl: string): Promise<string | null> => {
  const answer = await session.request({ method: "GET", url: joinUrl(appUrl, PATHS.config), headers: {} });
  if (answer.kind !== "response" || answer.status !== 200) return null;
  try {
    const config = JSON.parse(answer.body) as { otherOrigin?: unknown };
    return typeof config.otherOrigin === "string" ? config.otherOrigin : null;
  } catch {
    return null;
  }
};

export const checkHttp = async (session: TSession, appUrl: string): Promise<TCheckResult[]> => {
  const results: TCheckResult[] = [];

  const echo = await session.request(echoRequest(appUrl, "round-trip"));
  const echoFailure = echoProblem(echo, "round-trip");
  results.push(
    echoFailure
      ? fail("http.roundTrip", `POST ${PATHS.echo}: ${echoFailure}`, describeAnswer(echo))
      : pass(
          "http.roundTrip",
          "Method, headers and body go out; status, lower-case headers and raw body come back"
        )
  );

  const missing = await session.request({ method: "GET", url: joinUrl(appUrl, PATHS.missing), headers: {} });
  results.push(
    missing.kind === "response" && missing.status === 404
      ? pass("http.status", "A 404 comes back as a status, not as a network error")
      : fail("http.status", `GET ${PATHS.missing} must come back as status 404`, describeAnswer(missing))
  );

  const otherOrigin = await findOtherOrigin(session, appUrl);
  if (!otherOrigin) {
    results.push(
      fail(
        "http.otherOrigin",
        `GET ${PATHS.config} must answer 200 with {"otherOrigin": "<an origin the server also answers>"}`
      )
    );
    return results;
  }
  const refused = await session.request(echoRequest(otherOrigin, "other-origin"));
  results.push(
    refused.kind === "network"
      ? pass("http.otherOrigin", `A request to ${otherOrigin} is refused with error "network"`)
      : fail(
          "http.otherOrigin",
          `A request to ${otherOrigin} must get {error: "network"}: the shell answers only appUrl's origin`,
          describeAnswer(refused)
        )
  );
  return results;
};

// ---------------------------------------------------------------------------------------------------
// Add-only rules (ADR 0070): unknown messages and fields are ignored.
// ---------------------------------------------------------------------------------------------------

export const checkUnknownMessages = async (session: TSession, appUrl: string): Promise<TCheckResult> => {
  session.send({ type: "conformance.unknown", payload: { nested: [1, "two", null] } });
  session.send({ type: "command.result", id: "conformance-never-asked", ok: true });
  session.send({
    type: "log",
    level: "debug",
    message: "conformance: a log with an unknown field",
    extra: 1,
  });
  session.send({ type: "event", name: "conformance_unknown_event", payload: null, extra: { a: 1 } });

  // A known message with an unknown field must work as if the field weren't there.
  const echo = await session.request(echoRequest(appUrl, "unknown-fields"), {
    conformanceExtra: { added: "by a newer SDK Core" },
  });
  const problem = echoProblem(echo, "unknown-fields");
  return problem
    ? fail(
        "messages.unknown",
        `After unknown messages, an http.request with an unknown field failed: ${problem}`,
        describeAnswer(echo)
      )
    : pass("messages.unknown", "Unknown messages, an unknown answer id and unknown fields are ignored");
};

// ---------------------------------------------------------------------------------------------------
// Showing a survey (ENG-7623 #8, #9).
// ---------------------------------------------------------------------------------------------------

const surveyProps = (appUrl: string, workspaceId: string): TSurveyProps => ({
  survey: { id: "conformance-survey", name: "Conformance check", type: "app", questions: [], endings: [] },
  appUrl,
  workspaceId,
  contactId: undefined,
  isBrandingEnabled: false,
  languageCode: "default",
  placement: "bottomRight",
  clickOutside: true,
  overlay: "none",
  styling: {},
  appearance: "light",
  customCss: null,
  hiddenFieldsRecord: {},
});

/**
 * Show 1 and show 2 go out in one turn, so show 2 meets an open survey and must fail as `busy`. Show 1
 * is then asked to close. Show 3 follows once show 1 ended, so a shell that stays busy fails it. Every
 * show must end exactly once, whether the renderer loaded or failed before the close arrived.
 */
export const checkSurveys = async (
  session: TSession,
  appUrl: string,
  workspaceId: string
): Promise<TCheckResult[]> => {
  const props = surveyProps(appUrl, workspaceId);
  const ends = session.surveyEnds();
  const endsOf = (id: string): readonly TSurveyEnd[] => ends.get(id) ?? [];
  // No `Array.prototype.at`: older JavaScriptCore lacks it, and the build doesn't add it.
  const firstEndOf = (id: string): TSurveyEnd | undefined =>
    endsOf(id).length > 0 ? endsOf(id)[0] : undefined;
  const shown = ["conformance-show-1", "conformance-show-2", "conformance-show-3"];

  session.send({ type: "survey.show", id: shown[0], props });
  session.send({ type: "survey.show", id: shown[1], props });
  await session.waitUntil(() => endsOf(shown[1]).length > 0, TIMING.busyAnswerMs);

  await session.delay(TIMING.showOpenMs);
  session.send({ type: "survey.close", id: shown[0] });
  await session.waitUntil(() => endsOf(shown[0]).length > 0, TIMING.showEndMs);
  await session.delay(TIMING.graceMs);

  session.send({ type: "survey.show", id: shown[2], props });
  await session.delay(TIMING.showOpenMs);
  session.send({ type: "survey.close", id: shown[2] });
  await session.waitUntil(() => endsOf(shown[2]).length > 0, TIMING.showEndMs);
  await session.delay(TIMING.graceMs);

  const seen = Object.fromEntries(shown.map((id) => [id, endsOf(id)]));
  const strangers = [...ends.keys()].filter((id) => !shown.includes(id));
  const notOnce = shown.filter((id) => endsOf(id).length !== 1);
  let oneEnd = pass("survey.oneEnd", "Every show ended with exactly one survey.closed or survey.failed");
  if (strangers.length > 0) {
    oneEnd = fail("survey.oneEnd", `The shell ended shows SDK Core never sent: ${strangers.join(", ")}`, {
      ends: seen,
      strangers,
    });
  } else if (notOnce.length > 0) {
    oneEnd = fail(
      "survey.oneEnd",
      `Each show needs exactly one survey.closed or survey.failed; not so for ${notOnce.join(", ")}`,
      { ends: seen }
    );
  }

  const busyEnd = firstEndOf(shown[1]);
  const laterEnd = firstEndOf(shown[2]);
  let busy: TCheckResult;
  if (busyEnd?.type !== "survey.failed" || busyEnd.reason !== "busy") {
    busy = fail("survey.busy", 'A second show while one is open must get survey.failed {reason: "busy"}', {
      ends: seen,
    });
  } else if (laterEnd?.type === "survey.failed" && laterEnd.reason === "busy") {
    busy = fail("survey.busy", "The shell stayed busy after the open survey ended", { ends: seen });
  } else {
    busy = pass("survey.busy", "A second show gets busy, and the shell is free again once the survey ended");
  }

  return [oneEnd, busy];
};

// ---------------------------------------------------------------------------------------------------
// Storage (ENG-7623 #4): one key, read once as `start.saved`, written in order.
// ---------------------------------------------------------------------------------------------------

/** The main run's writes, in one turn. Only an in-order shell ends with save 3. */
export const writeStorage = (session: TSession): void => {
  session.send({ type: "storage.save", value: savedValue(1) });
  session.send({ type: "storage.remove" });
  session.send({ type: "storage.save", value: savedValue(2) });
  session.send({ type: "storage.save", value: savedValue(3) });
};

const savedSeq = (saved: string | null): unknown => {
  if (saved === null) return null;
  try {
    const parsed = JSON.parse(saved) as { formbricksConformance?: { seq?: unknown } };
    return parsed.formbricksConformance?.seq;
  } catch {
    return undefined;
  }
};

const firstDifference = (a: string, b: string): number => {
  let index = 0;
  while (index < a.length && index < b.length && a[index] === b[index]) index += 1;
  return index;
};

export const checkSavedAfterRestart = (saved: string | null): TCheckResult[] => {
  const expected = savedValue(3);
  const seq = savedSeq(saved);

  let order: TCheckResult;
  if (seq === 3) {
    order = pass("storage.order", "storage.save and storage.remove were applied in the order sent");
  } else if (saved === null) {
    order = fail(
      "storage.order",
      "start.saved is null: nothing was kept, or storage.remove was applied after the saves that followed it"
    );
  } else if (seq === 1 || seq === 2) {
    order = fail(
      "storage.order",
      `An older save won (save ${String(seq)} of 3): messages were applied out of order`
    );
  } else {
    order = fail("storage.order", "start.saved isn't anything the main run saved", { length: saved.length });
  }

  const savedOk =
    saved === expected
      ? pass("storage.saved", "start.saved is exactly the last value storage.save sent")
      : fail("storage.saved", "start.saved must be exactly the last value storage.save sent, unchanged", {
          length: saved?.length ?? null,
          expectedLength: expected.length,
          firstDifferenceAt: saved === null ? null : firstDifference(saved, expected),
        });

  return [order, savedOk];
};

/** The restart run ends with a save then a remove, so the next start must get `saved: null`. */
export const writeRemoveProbe = (session: TSession): void => {
  session.send({ type: "storage.save", value: REMOVE_PROBE });
  session.send({ type: "storage.remove" });
};

export const checkSavedAfterRemove = (saved: string | null): TCheckResult => {
  if (saved === null) return pass("storage.removed", "After storage.remove the next start gets saved: null");
  return fail(
    "storage.removed",
    saved === REMOVE_PROBE
      ? "storage.remove was not applied: the value saved before it came back"
      : "start.saved must be null after storage.remove",
    { length: saved.length }
  );
};

// ---------------------------------------------------------------------------------------------------
// Calls before `ready` (ENG-7623 #7): at most 100 wait in the shell; the oldest are dropped, never a `setup`.
// ---------------------------------------------------------------------------------------------------

export const checkQueue = (received: readonly string[]): TCheckResult => {
  // The setup takes one of the places, so one more track is dropped.
  const tracksKept = QUEUE_LIMIT - 1;
  const dropped = QUEUE_CALLS - tracksKept;
  const expected = [
    "setup",
    ...Array.from({ length: tracksKept }, (_, index) => queueCode(index + dropped + 1)),
  ];
  if (received.join("\n") === expected.join("\n")) {
    return pass(
      "queue.order",
      `The setup and the last ${tracksKept.toString()} of ${QUEUE_CALLS.toString()} tracks made before ready arrived, in order`
    );
  }
  return fail(
    "queue.order",
    `Expected the setup, then the last ${tracksKept.toString()} tracks (${expected[1]} … ${expected[expected.length - 1]}), in order, once each`,
    { count: received.length, first: received.slice(0, 3), last: received.slice(-3) }
  );
};
