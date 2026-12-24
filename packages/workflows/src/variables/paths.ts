import type { TWorkflowStepType } from "../types/steps";
import type { TWorkflowRunContext } from "./context";

/**
 * Where a Variable's value comes from. Only these prefixes are accepted, so later namespaces
 * (`run.`, `item.`) can be added without meeting saved workflows that already use them (ADR 0045).
 * `schedule.` is the Schedule trigger's own (ADR 0086).
 */
export const WORKFLOW_VARIABLE_SOURCES = ["payload", "steps", "response", "schedule"] as const;

/** What a scheduled run reads under `schedule.` (ADR 0086): both come from the firing, not the clock. */
export const WORKFLOW_SCHEDULE_VARIABLES = ["scheduledAt", "date"] as const;
export type TWorkflowScheduleVariable = (typeof WORKFLOW_SCHEDULE_VARIABLES)[number];
export type TWorkflowVariableSource = (typeof WORKFLOW_VARIABLE_SOURCES)[number];

/** Segments refused everywhere: reading them could reach an object's prototype. */
export const REFUSED_WORKFLOW_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  "__proto__",
  "prototype",
  "constructor",
]);

/**
 * One path segment: the characters a recall id already allows. A key holding anything else (a dot,
 * a space, `/`, `#`) can't be reached, since the recall token couldn't carry it.
 */
export const WORKFLOW_PATH_SEGMENT_PATTERN_SOURCE = "[A-Za-z0-9_-]+";

/**
 * A whole Variable path as a regex source without anchors, for recall tokens:
 * `payload.a.b`, `steps.<stepId>…`, `response.<questionId>`, `response.<questionId>.<fieldId>` (one form
 * field of a Form fields question, ADR 0112), `schedule.<value>`.
 */
export const WORKFLOW_VARIABLE_PATH_PATTERN_SOURCE = String.raw`(?:payload|steps|response|schedule)(?:\.${WORKFLOW_PATH_SEGMENT_PATTERN_SOURCE})+`;

export const MAX_WORKFLOW_VARIABLE_PATH_LENGTH = 512;

const SEGMENT_PATTERN = new RegExp(`^${WORKFLOW_PATH_SEGMENT_PATTERN_SOURCE}$`);

/**
 * What each step type gives later steps as `steps.<id>.<output>` (ADR 0045, 0080): `value` is one value,
 * `json` a value whose own paths can be read too (an HTTP request's answer). Other output fields (an
 * email's message id, an If/else's branch) are bookkeeping, not Variables. Every step type before Create
 * invite gave `status`, so they keep it; a Create invite step gives its six outputs and nothing else.
 */
export const WORKFLOW_STEP_OUTPUTS: Record<TWorkflowStepType, Readonly<Record<string, "value" | "json">>> = {
  send_email: { status: "value" },
  http_request: { status: "value", body: "json" },
  create_invite: {
    surveyInviteLink: "value",
    surveyInviteId: "value",
    contactId: "value",
    contactEmail: "value",
    isContactFound: "value",
    isNewInvite: "value",
  },
  if_else: { status: "value" },
  filter: { status: "value" },
  switch: { status: "value" },
};

/** The Create survey invite outputs as the refusal names them, from the table so it can't go stale. */
const CREATE_INVITE_OUTPUT_LIST = (() => {
  const keys = Object.keys(WORKFLOW_STEP_OUTPUTS.create_invite);
  return `${keys.slice(0, -1).join(", ")} or ${keys.at(-1)}`;
})();

/** Every output of any step type, for the grammar, which can't know a step's type from its path. */
const ANY_STEP_OUTPUT: ReadonlyMap<string, "value" | "json"> = new Map(
  Object.values(WORKFLOW_STEP_OUTPUTS).flatMap((outputs) => Object.entries(outputs))
);

const isOutputOfKind = (kind: "value" | "json" | undefined, rest: readonly string[]): boolean =>
  kind === "json" || (kind === "value" && rest.length === 0);

const isStepOutputPath = ([, field, ...rest]: readonly string[]): boolean =>
  isOutputOfKind(ANY_STEP_OUTPUT.get(field), rest);

/**
 * Why `steps.<id>.<field…>` can't be read from a step of `stepType`, or null. The grammar takes any step
 * type's outputs; the Enable checks, which know each step's type, ask this.
 */
export const getWorkflowStepOutputProblem = (
  stepType: TWorkflowStepType,
  [field, ...rest]: readonly string[]
): string | null => {
  const outputs = WORKFLOW_STEP_OUTPUTS[stepType];
  if (isOutputOfKind(Object.hasOwn(outputs, field) ? outputs[field] : undefined, rest)) return null;
  return `A ${stepType} step gives ${Object.keys(outputs).join(", ")}, not ${field}`;
};

export type TParsedWorkflowVariablePath =
  | { ok: true; source: TWorkflowVariableSource; segments: string[] }
  | { ok: false; error: string };

const isVariableSource = (value: string): value is TWorkflowVariableSource =>
  (WORKFLOW_VARIABLE_SOURCES as readonly string[]).includes(value);

const PREFIX_LIST = WORKFLOW_VARIABLE_SOURCES.map((source) => `${source}.`).join(", ");

/** Checks a Variable path's grammar. Pure; says nothing about whether the value exists in a run. */
export const parseWorkflowVariablePath = (path: string): TParsedWorkflowVariablePath => {
  if (path.length > MAX_WORKFLOW_VARIABLE_PATH_LENGTH) {
    return {
      ok: false,
      error: `Variable path is longer than ${MAX_WORKFLOW_VARIABLE_PATH_LENGTH} characters`,
    };
  }

  const [source, ...segments] = path.split(".");
  if (!isVariableSource(source)) {
    return { ok: false, error: `Variable path must start with ${PREFIX_LIST}` };
  }
  if (segments.length === 0) {
    return { ok: false, error: `Variable path ${source} must name a value after the prefix` };
  }

  for (const segment of segments) {
    if (REFUSED_WORKFLOW_PATH_SEGMENTS.has(segment)) {
      return { ok: false, error: `Variable path segment ${segment} is not allowed` };
    }
    if (!SEGMENT_PATTERN.test(segment)) {
      return { ok: false, error: "Variable path segments may only contain letters, digits, _ and -" };
    }
  }

  if (source === "response" && segments.length > 2) {
    return {
      ok: false,
      error:
        "A response Variable names one question, or one field of a form: response.<questionId> or response.<questionId>.<fieldId>",
    };
  }

  if (
    source === "schedule" &&
    (segments.length !== 1 || !(WORKFLOW_SCHEDULE_VARIABLES as readonly string[]).includes(segments[0]))
  ) {
    return { ok: false, error: "A schedule Variable reads schedule.scheduledAt or schedule.date" };
  }

  if (source === "steps" && !isStepOutputPath(segments)) {
    return {
      ok: false,
      error: `A step Variable reads steps.<stepId>.status, steps.<stepId>.body.<path>, or a Create survey invite step's ${CREATE_INVITE_OUTPUT_LIST}`,
    };
  }

  return { ok: true, source, segments };
};

export const isWorkflowVariablePath = (path: string): boolean => parseWorkflowVariablePath(path).ok;

export type TResolvedWorkflowVariable =
  | { found: true; value: unknown }
  | { found: false; reason: "invalid" | "missing" | "list" };

const MISSING: TResolvedWorkflowVariable = { found: false, reason: "missing" };
const LIST: TResolvedWorkflowVariable = { found: false, reason: "list" };

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Walks own properties only; a list on the way or at the end is refused until loops exist (ENG-7173). */
const readObjectPath = (root: unknown, segments: readonly string[]): TResolvedWorkflowVariable => {
  let current: unknown = root;
  for (const segment of segments) {
    if (Array.isArray(current)) return LIST;
    if (!isPlainRecord(current) || !Object.hasOwn(current, segment)) return MISSING;
    current = current[segment];
  }
  if (Array.isArray(current)) return LIST;
  if (current === undefined || current === null) return MISSING;
  return { found: true, value: current };
};

/**
 * Reads a Variable from a run's context. `null` and absent values are "missing", so the caller uses
 * the fallback. Survey answers that are lists keep their list (recall joins them in text); payload
 * and step-output paths that go into or end at a list are refused (`reason: "list"`).
 */
export const resolveWorkflowVariable = (
  context: TWorkflowRunContext,
  path: string
): TResolvedWorkflowVariable => {
  const parsed = parseWorkflowVariablePath(path);
  if (!parsed.ok) return { found: false, reason: "invalid" };

  switch (parsed.source) {
    case "payload":
      return context.payload ? readObjectPath(context.payload, parsed.segments) : MISSING;
    case "steps": {
      const [stepId, ...rest] = parsed.segments;
      if (!Object.hasOwn(context.steps, stepId)) return MISSING;
      return readObjectPath(context.steps[stepId], rest);
    }
    case "schedule": {
      const value = context.schedule?.[parsed.segments[0] as TWorkflowScheduleVariable];
      return value ? { found: true, value } : MISSING;
    }
    case "response": {
      const data = context.response?.data;
      const [questionId] = parsed.segments;
      if (!data || !Object.hasOwn(data, questionId)) return MISSING;
      if (parsed.segments.length > 1) return readObjectPath(data, parsed.segments);
      const value = data[questionId];
      return value === undefined || value === null ? MISSING : { found: true, value };
    }
  }
  throw new Error(`Unhandled variable source: ${String(parsed.source satisfies never)}`);
};
