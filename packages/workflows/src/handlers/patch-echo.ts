import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  type TPatchWorkflowInput,
  type TWorkflowPatchEchoKey,
  WORKFLOW_PATCH_ECHO_KEYS,
  ZPatchWorkflowInput,
} from "../contracts/inputs";
import { type WorkflowInvalidParam, WorkflowReadOnlyFieldError, staleWorkflowError } from "../errors";
import type { WorkflowRowWithLastRun } from "../services/ports";
import { type TWorkflowDefinition, ZWorkflowDefinitionInput } from "../types/document";
import { deriveWorkflowTrigger, toWorkflowResource } from "./serializers";

/**
 * Server-owned fields of the workflow resource that a PATCH body may echo (ENG-3080), so a client can
 * fetch a workflow, change one field and send it back. Same rules as the survey PATCH (ENG-3069,
 * `apps/web/app/api/v3/surveys/prepare.ts`):
 *
 * - verified: echoing the value GET returned is a no-op, a different one is a 422 `read_only_field`;
 * - ignored: `creator`, `lastRun` and `runCount` change on their own (a run can finish between the GET
 *   and the PATCH), so verifying them would reject an honest echo;
 * - `updatedAt`: an optimistic-concurrency precondition, enforced at the write.
 *
 * They are split off the raw body before the writable fields are parsed, so the strict patch schema
 * never sees them.
 */

type TEchoes = Partial<Record<TWorkflowPatchEchoKey, unknown>>;

export interface TWorkflowPatchPrecondition {
  expectedUpdatedAt: Date;
}

const splitWorkflowPatchEchoes = (body: unknown): { echoes: TEchoes; rest: unknown } => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { echoes: {}, rest: body };
  }

  const rest = { ...(body as Record<string, unknown>) };
  const echoes: TEchoes = {};
  for (const key of WORKFLOW_PATCH_ECHO_KEYS) {
    if (!Object.hasOwn(rest, key)) continue;
    echoes[key] = rest[key];
    delete rest[key];
  }
  return { echoes, rest };
};

const readOnlyIssue = (name: string, reason: string, submitted: unknown): WorkflowInvalidParam => ({
  name,
  reason,
  code: "read_only_field",
  // The submitted value goes in `identifier`, never interpolated into `reason`.
  ...(typeof submitted === "string" ? { identifier: submitted } : {}),
});

/** The ISO 8601 date-time GET returns. `new Date()` alone would read `"1"` as the year 2001. */
const ZIsoDateTime = z.iso.datetime({ offset: true });

const sameInstant = (submitted: unknown, stored: Date): boolean => {
  const parsed = ZIsoDateTime.safeParse(submitted);
  return parsed.success && new Date(parsed.data).getTime() === stored.getTime();
};

const ECHO_GET = "omit it or echo the value returned by GET";

type TVerifiedKey = "id" | "workspaceId" | "status" | "createdBy" | "createdAt";

const VERIFIED_FIELDS: Record<
  TVerifiedKey,
  { matches: (submitted: unknown, stored: WorkflowRowWithLastRun) => boolean; reason: string }
> = {
  id: {
    matches: (submitted, stored) => submitted === stored.id,
    reason: `Field 'id' is read-only and must match the workflow being patched; ${ECHO_GET}`,
  },
  workspaceId: {
    matches: (submitted, stored) => submitted === stored.workspaceId,
    reason: "Field 'workspaceId' is read-only; a workflow cannot be moved to another workspace",
  },
  status: {
    matches: (submitted, stored) => submitted === stored.status,
    reason:
      "Field 'status' cannot be changed through PATCH; use the enable, disable, archive and unarchive operations",
  },
  createdBy: {
    matches: (submitted, stored) => submitted === stored.createdBy,
    reason: `Field 'createdBy' is server-owned and cannot be changed; ${ECHO_GET}`,
  },
  createdAt: {
    matches: (submitted, stored) => sameInstant(submitted, stored.createdAt),
    reason: `Field 'createdAt' is server-owned and cannot be changed; ${ECHO_GET}`,
  },
};

const DERIVED_REASON = {
  triggerType:
    "Field 'triggerType' is derived from definition.trigger; change the trigger in the definition instead",
  surveyId:
    "Field 'surveyId' is derived from definition.trigger; change the trigger's survey in the definition instead",
} as const;

/**
 * Check the echoed fields against the stored workflow. The derived `triggerType` / `surveyId` may echo
 * either the stored value (what GET returned) or the one the submitted definition derives, so a client
 * that moves the trigger in the definition is not made to also rewrite the copies.
 */
const verifyWorkflowPatchEchoes = (
  stored: WorkflowRowWithLastRun,
  echoes: TEchoes,
  submittedDefinition: TWorkflowDefinition | undefined
): { issues: WorkflowInvalidParam[]; precondition?: TWorkflowPatchPrecondition } => {
  const issues: WorkflowInvalidParam[] = [];

  for (const key of Object.keys(VERIFIED_FIELDS) as TVerifiedKey[]) {
    if (!Object.hasOwn(echoes, key)) continue;
    const { matches, reason } = VERIFIED_FIELDS[key];
    if (!matches(echoes[key], stored)) issues.push(readOnlyIssue(key, reason, echoes[key]));
  }

  const storedTrigger = deriveWorkflowTrigger(stored.definition);
  const submittedTrigger = submittedDefinition ? deriveWorkflowTrigger(submittedDefinition) : storedTrigger;
  for (const key of ["triggerType", "surveyId"] as const) {
    if (!Object.hasOwn(echoes, key)) continue;
    const submitted = echoes[key];
    if (submitted !== storedTrigger[key] && submitted !== submittedTrigger[key]) {
      issues.push(readOnlyIssue(key, DERIVED_REASON[key], submitted));
    }
  }

  if (!Object.hasOwn(echoes, "updatedAt")) return { issues };

  const parsed = ZIsoDateTime.safeParse(echoes.updatedAt);
  if (!parsed.success) {
    issues.push(
      readOnlyIssue(
        "updatedAt",
        "Field 'updatedAt' must be the ISO 8601 date-time returned by GET; it acts as an optimistic-concurrency precondition",
        echoes.updatedAt
      )
    );
    return { issues };
  }
  return { issues, precondition: { expectedUpdatedAt: new Date(parsed.data) } };
};

/**
 * Whether a submitted definition is the one GET returns for the stored workflow (secret headers masked),
 * so sending it back is not an edit. Both sides go through the same JSON round trip and input parse, so
 * defaults and key order cannot make an unchanged definition look changed. A stored definition that no
 * longer passes the input schema counts as changed.
 */
const isUnchangedDefinition = (stored: WorkflowRowWithLastRun, submitted: TWorkflowDefinition): boolean => {
  const { definition: returned } = toWorkflowResource(stored);
  const readBack = ZWorkflowDefinitionInput.safeParse(JSON.parse(JSON.stringify(returned)));
  return readBack.success && isDeepStrictEqual(readBack.data, submitted);
};

/** Nothing left to write: every field sent was a verified echo or an unchanged enabled definition. */
export const isEmptyWorkflowPatch = (input: TPatchWorkflowInput): boolean =>
  input.name === undefined && input.description === undefined && input.definition === undefined;

/**
 * Parse a PATCH body against the stored workflow: split off and verify the echoed server-owned fields
 * (422 `read_only_field`), parse the writable ones (400), and check the `updatedAt` precondition against
 * the row just read (409) — before anything, secret values included, is written. The compare-and-set in
 * the UPDATE then closes the window between that read and the write.
 *
 * An enabled workflow's live version is immutable, so a `definition` there is refused by the caller —
 * unless it is the one GET returned, which is not an edit and is dropped here. On a draft or disabled
 * workflow it is written as before.
 */
export const parseWorkflowPatchBody = (
  stored: WorkflowRowWithLastRun,
  body: unknown
): { input: TPatchWorkflowInput; precondition?: TWorkflowPatchPrecondition } => {
  const { echoes, rest } = splitWorkflowPatchEchoes(body);
  const input = ZPatchWorkflowInput.parse(rest);
  const { issues, precondition } = verifyWorkflowPatchEchoes(stored, echoes, input.definition);
  if (issues.length > 0) throw new WorkflowReadOnlyFieldError(issues);
  if (precondition && precondition.expectedUpdatedAt.getTime() !== stored.updatedAt.getTime()) {
    throw staleWorkflowError(stored.updatedAt);
  }

  if (stored.status === "enabled" && input.definition && isUnchangedDefinition(stored, input.definition)) {
    const { definition: _unchanged, ...withoutDefinition } = input;
    return { input: withoutDefinition, precondition };
  }
  return { input, precondition };
};
