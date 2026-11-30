import { z } from "zod";
import { type TWorkflowPatchEchoKey, WORKFLOW_PATCH_ECHO_KEYS } from "../contracts/inputs";
import { WorkflowConflictError, type WorkflowInvalidParam } from "../errors";
import type { WorkflowRowWithLastRun } from "../services/ports";
import type { TWorkflowDefinition } from "../types/document";
import { deriveWorkflowTrigger } from "./serializers";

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

export const splitWorkflowPatchEchoes = (body: unknown): { echoes: TEchoes; rest: unknown } => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { echoes: {}, rest: body };
  }

  const rest = { ...(body as Record<string, unknown>) };
  const echoes: TEchoes = {};
  for (const key of WORKFLOW_PATCH_ECHO_KEYS) {
    if (!(key in rest)) continue;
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

const sameInstant = (submitted: unknown, stored: Date): boolean =>
  typeof submitted === "string" && new Date(submitted).getTime() === stored.getTime();

/** The ISO 8601 date-time GET returns. `new Date()` alone would read `"1"` as the year 2001. */
const ZExpectedUpdatedAt = z.iso.datetime({ offset: true });

type TVerifiedKey = "id" | "workspaceId" | "status" | "createdBy" | "createdAt";

const VERIFIED_FIELDS: Record<
  TVerifiedKey,
  { matches: (submitted: unknown, stored: WorkflowRowWithLastRun) => boolean; reason: string }
> = {
  id: {
    matches: (submitted, stored) => submitted === stored.id,
    reason:
      "Field 'id' is read-only and must match the workflow being patched; omit it or echo the value returned by GET",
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
    reason:
      "Field 'createdBy' is server-owned and cannot be changed; omit it or echo the value returned by GET",
  },
  createdAt: {
    matches: (submitted, stored) => sameInstant(submitted, stored.createdAt),
    reason:
      "Field 'createdAt' is server-owned and cannot be changed; omit it or echo the value returned by GET",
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
export const verifyWorkflowPatchEchoes = (
  stored: WorkflowRowWithLastRun,
  echoes: TEchoes,
  submittedDefinition: TWorkflowDefinition | undefined
): { issues: WorkflowInvalidParam[]; precondition?: TWorkflowPatchPrecondition } => {
  const issues: WorkflowInvalidParam[] = [];

  for (const key of Object.keys(VERIFIED_FIELDS) as TVerifiedKey[]) {
    if (!(key in echoes)) continue;
    const { matches, reason } = VERIFIED_FIELDS[key];
    if (!matches(echoes[key], stored)) issues.push(readOnlyIssue(key, reason, echoes[key]));
  }

  const storedTrigger = deriveWorkflowTrigger(stored.definition);
  const submittedTrigger = submittedDefinition ? deriveWorkflowTrigger(submittedDefinition) : storedTrigger;
  for (const key of ["triggerType", "surveyId"] as const) {
    if (!(key in echoes)) continue;
    const submitted = echoes[key];
    if (submitted !== storedTrigger[key] && submitted !== submittedTrigger[key]) {
      issues.push(readOnlyIssue(key, DERIVED_REASON[key], submitted));
    }
  }

  if (!("updatedAt" in echoes)) return { issues };

  const parsed = ZExpectedUpdatedAt.safeParse(echoes.updatedAt);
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

/** 409 for a precondition the stored workflow no longer meets; the detail says what to re-read. */
export const staleWorkflowError = (currentUpdatedAt: Date): WorkflowConflictError =>
  new WorkflowConflictError(
    `The workflow was modified since it was last read; updatedAt is now ${currentUpdatedAt.toISOString()}. Re-read the workflow and retry.`
  );
