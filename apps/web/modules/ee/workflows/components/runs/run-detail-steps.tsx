"use client";

import type { TFunction } from "i18next";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useOrganization } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { cn } from "@/lib/cn";
import { getReportingTimeZone } from "@/lib/date-ranges";
import { useBoundTriggerSurvey } from "@/modules/ee/workflows/hooks/use-bound-trigger-survey";
import { useWorkflowSurvey } from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import { getSurveyChoiceLabels } from "@/modules/ee/workflows/lib/choice-conditions";
import { formatInviteExpiresAt } from "@/modules/ee/workflows/lib/create-invite-panel";
import { getWorkflowTriggerTypeLabel } from "@/modules/ee/workflows/lib/display";
import { describeWorkflowCondition } from "@/modules/ee/workflows/lib/if-else-summary";
import type {
  TRunDetailBadge,
  TRunDetailConditionResult,
  TRunDetailCreateInviteRow,
  TRunDetailFilterRow,
  TRunDetailHttpRequestRow,
  TRunDetailIfElseRow,
  TRunDetailRow,
  TRunDetailSendEmailRow,
  TRunDetailStepRow,
  TRunDetailSwitchBranch,
  TRunDetailSwitchRow,
  TRunDetailTriggerRow,
} from "@/modules/ee/workflows/lib/run-detail-rows";
import { getRunValueClassName } from "@/modules/ee/workflows/lib/run-display";
import { Badge } from "@/modules/ui/components/badge";
import { CodeBlock } from "@/modules/ui/components/code-block";
import { RunBadgeTick } from "./run-badge-tick";
import { RunJsonCode } from "./run-json-code";

type TBadgeType = "warning" | "success" | "error" | "gray";

/** A step's result as a badge, the same in run detail and on the Runs view's canvas. */
export const getRunDetailBadge = (
  badge: TRunDetailBadge,
  t: TFunction
): { label: string; type: TBadgeType; tick?: "single" } => {
  switch (badge) {
    case "succeeded":
      return { label: t("common.succeeded"), type: "success", tick: "single" };
    case "failed":
      return { label: t("common.failed"), type: "error" };
    case "running":
      return { label: t("common.running"), type: "warning" };
    case "skipped":
      return { label: t("common.skipped"), type: "gray" };
    case "pending":
      return { label: t("common.pending"), type: "gray" };
    case "not_taken":
      return { label: t("workspace.workflows.run_step_not_taken"), type: "gray" };
    case "would_send":
      return { label: t("workspace.workflows.run_step_would_send"), type: "gray", tick: "single" };
    case "would_call":
      return { label: t("workspace.workflows.run_step_would_call"), type: "gray", tick: "single" };
    case "would_create":
      return { label: t("workspace.workflows.run_step_would_create"), type: "gray", tick: "single" };
    case "sending":
      return { label: t("workspace.workflows.run_step_sending"), type: "warning" };
    case "sent":
      return { label: t("workspace.workflows.run_step_sent"), type: "success", tick: "single" };
    case "delivery_failed":
      return { label: t("common.failed"), type: "error" };
    case "outcome_unknown":
      return { label: t("workspace.workflows.run_step_outcome_unknown"), type: "warning" };
  }
  const exhaustiveCheck: never = badge;
  return exhaustiveCheck;
};

const getStepTypeLabel = (stepType: string, t: TFunction): string => {
  switch (stepType) {
    case "if_else":
      return t("workspace.workflows.if_else");
    case "filter":
      return t("workspace.workflows.filter");
    case "switch":
      return t("workspace.workflows.switch");
    case "send_email":
      return t("workspace.workflows.send_email");
    case "http_request":
      return t("workspace.workflows.http_request");
    case "create_invite":
      return t("workspace.workflows.create_invite");
    default:
      return stepType;
  }
};

const getBranchLabel = (branch: "then" | "else", t: TFunction): string =>
  branch === "then" ? t("workspace.workflows.branch_then") : t("workspace.workflows.branch_else");

/** A Switch branch by its name: Default, the case's name, or "Case 2" for one without a name. */
const getSwitchBranchLabel = (branch: TRunDetailSwitchBranch, t: TFunction): string => {
  if (branch.isDefault) return t("workspace.workflows.switch_default");
  if (branch.name) return branch.name;
  return branch.number === null
    ? t("workspace.workflows.run_case_unknown")
    : t("workspace.workflows.switch_case_name_default", { number: branch.number });
};

const RowFrame = ({
  position,
  title,
  duration,
  badge,
  isMuted = false,
  onSelect,
  children,
}: {
  readonly position: number;
  readonly title: string;
  readonly duration: string | null;
  readonly badge: { label: string; type: TBadgeType; tick?: "single" | "double" };
  readonly isMuted?: boolean;
  /** Makes the title a button that opens this step (the Runs view's run summary). */
  readonly onSelect?: () => void;
  readonly children?: React.ReactNode;
}) => (
  <li className={cn("rounded-lg border border-slate-200 bg-white p-4", isMuted && "bg-slate-50")}>
    <div className="flex items-center gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-700">
        {position}
      </span>
      {onSelect ? (
        <button
          type="button"
          onClick={onSelect}
          className={cn(
            "min-w-0 truncate text-left text-sm font-medium hover:underline",
            isMuted ? "text-slate-500" : "text-slate-800"
          )}>
          {title}
        </button>
      ) : (
        <span
          className={cn(
            "min-w-0 truncate text-sm font-medium",
            isMuted ? "text-slate-500" : "text-slate-800"
          )}>
          {title}
        </span>
      )}
      <span className="shrink-0 text-xs text-slate-500">{duration ?? "—"}</span>
      <span className="ml-auto shrink-0">
        <Badge
          text={badge.label}
          type={badge.type}
          size="tiny"
          icon={badge.tick ? <RunBadgeTick tick={badge.tick} /> : undefined}
        />
      </span>
    </div>
    {children ? <div className="mt-3 flex flex-col gap-2">{children}</div> : null}
  </li>
);

const FieldLine = ({ label, value }: { readonly label: string; readonly value: React.ReactNode }) => (
  <div className="grid grid-cols-[7rem_1fr] gap-2 text-xs">
    <dt className="text-slate-500">{label}</dt>
    <dd className={cn("min-w-0 text-slate-800", getRunValueClassName("text"))}>{value}</dd>
  </div>
);

/** Each condition "(matched)" / "(not matched)" in words, no icons (mock screen 7), then the outcome. */
const ConditionResults = ({
  conditions,
  outcome,
}: Readonly<{ conditions: TRunDetailConditionResult[]; outcome: string | null }>) => {
  const { t } = useTranslation();
  // In the editor, picked choices (DC11) read by their label; elsewhere by id.
  const survey = useBoundTriggerSurvey();
  const choiceLabels = useMemo(() => getSurveyChoiceLabels(survey), [survey]);
  if (conditions.length === 0 && !outcome) return null;
  const parts = conditions.map(({ id, matched, condition }, index) => {
    const text =
      (condition ? describeWorkflowCondition(condition, t, undefined, choiceLabels) : null) ??
      t("workspace.workflows.run_condition_unknown", { number: index + 1 });
    return {
      id,
      text: matched
        ? t("workspace.workflows.run_condition_matched", { condition: text })
        : t("workspace.workflows.run_condition_not_matched", { condition: text }),
    };
  });
  return (
    <p className="text-xs text-slate-600">
      {parts.map((part, index) => (
        <span key={part.id}>
          {index > 0 ? " · " : null}
          {part.text}
        </span>
      ))}
      {outcome ? (
        <>
          {" → "}
          <b>{outcome}</b>
        </>
      ) : null}
    </p>
  );
};

const IfElseBody = ({ row }: { readonly row: TRunDetailIfElseRow }) => {
  const { t } = useTranslation();
  return (
    <ConditionResults
      conditions={row.conditions}
      outcome={row.branch ? getBranchLabel(row.branch, t) : null}
    />
  );
};

/** A Filter's conditions, then whether the run went on or ended there (ADR 0056). */
const FilterBody = ({ row }: { readonly row: TRunDetailFilterRow }) => {
  const { t } = useTranslation();
  let outcome: string | null = null;
  if (row.passed === true) outcome = t("workspace.workflows.run_filter_passed");
  if (row.passed === false) outcome = t("workspace.workflows.run_filter_ended");
  return <ConditionResults conditions={row.conditions} outcome={outcome} />;
};

/** "Gold (not matched) · Silver (matched) → Silver": the cases tried, in words, then the case taken as a badge. */
const SwitchBody = ({ row }: { readonly row: TRunDetailSwitchRow }) => {
  const { t } = useTranslation();
  if (row.cases.length === 0 && !row.taken) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
      {row.cases.length > 0 ? (
        <span>
          {row.cases
            .map(({ matched, ...branch }) => {
              const name = getSwitchBranchLabel({ ...branch, isDefault: false }, t);
              return matched
                ? t("workspace.workflows.run_condition_matched", { condition: name })
                : t("workspace.workflows.run_condition_not_matched", { condition: name });
            })
            .join(" · ")}
        </span>
      ) : null}
      {row.taken ? (
        <>
          <span aria-hidden="true">→</span>
          <span className="sr-only">{t("workspace.workflows.run_switch_case_taken")}</span>
          <Badge text={getSwitchBranchLabel(row.taken, t)} type="gray" size="tiny" />
        </>
      ) : null}
    </div>
  );
};

const SendEmailBody = ({ row }: { readonly row: TRunDetailSendEmailRow }) => {
  const { t } = useTranslation();
  if (!row.recipient && !row.subject && !row.brandKitName) return null;
  return (
    <dl className="flex flex-col gap-1">
      {row.recipient ? (
        <FieldLine label={t("workspace.workflows.run_email_recipient")} value={row.recipient} />
      ) : null}
      {row.subject ? (
        <FieldLine label={t("workspace.workflows.run_email_subject")} value={row.subject} />
      ) : null}
      {/* The kit's name when the email went out; a run recorded before kits were kept shows none. */}
      {row.brandKitName ? (
        <FieldLine label={t("workspace.workflows.run_email_brand_kit")} value={row.brandKitName} />
      ) : null}
    </dl>
  );
};

const HttpRequestBody = ({ row }: { readonly row: TRunDetailHttpRequestRow }) => {
  const { t } = useTranslation();
  return (
    <>
      {row.requestText ? (
        <>
          <p className="text-xs font-medium text-slate-700">{t("workspace.workflows.run_http_request")}</p>
          <CodeBlock language="text" noMargin>
            {row.requestText}
          </CodeBlock>
          {row.requestBodyTruncated ? (
            <p className="text-xs text-slate-500">{t("workspace.workflows.run_http_body_truncated")}</p>
          ) : null}
        </>
      ) : null}
      {row.response ? (
        <>
          <p className="text-xs font-medium text-slate-700">
            {t("workspace.workflows.run_http_response", { status: row.response.status })}
          </p>
          {row.response.bodyText ? (
            <CodeBlock language="json" noMargin>
              {row.response.bodyText}
            </CodeBlock>
          ) : null}
          {row.response.bodyTruncated ? (
            <p className="text-xs text-slate-500">{t("workspace.workflows.run_http_body_truncated")}</p>
          ) : null}
        </>
      ) : null}
      {row.testSample === "used" ? (
        <p className="text-xs text-slate-500">{t("workspace.workflows.run_http_test_sample_used")}</p>
      ) : null}
      {row.testSample === "missing" ? (
        <p className="text-xs text-amber-700">{t("workspace.workflows.run_http_test_sample_missing")}</p>
      ) : null}
      {row.httpError ? <p className="text-xs text-slate-600">{row.httpError}</p> : null}
    </>
  );
};

/**
 * A Create invite step (ADR 0081): the invite's ID as text with no link to it, the link with its token
 * masked for everyone alike, and what the step filled in. A Test run says what it would create.
 */
const CreateInviteBody = ({
  row,
  isTestRun,
}: {
  readonly row: TRunDetailCreateInviteRow;
  readonly isTestRun: boolean;
}) => {
  const { t, i18n } = useTranslation();
  // Read by its id: the survey's name, or its id when it can't be read (deleted, or not visible).
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty survey ID means there is no survey to load
  const surveyName = useWorkflowSurvey(row.surveyId || null).survey?.name ?? row.surveyId;
  const { organization } = useOrganization();
  const timeZone = getReportingTimeZone(organization?.displayTimeZone);
  let created: string | null = null;
  if (row.created === true) {
    created = isTestRun
      ? t("workspace.workflows.run_invite_would_create")
      : t("workspace.workflows.run_invite_created_by_run");
  } else if (row.created === false) {
    created = t("workspace.workflows.run_invite_existed");
  }
  return (
    <>
      <dl className="flex flex-col gap-1">
        {surveyName ? (
          <FieldLine label={t("workspace.workflows.create_invite_survey")} value={surveyName} />
        ) : null}
        {row.inviteId ? (
          <FieldLine
            label={t("workspace.workflows.create_invite_output_invite_id")}
            value={<span className={getRunValueClassName("id")}>{row.inviteId}</span>}
          />
        ) : null}
        {created ? (
          <FieldLine label={t("workspace.workflows.create_invite_output_created")} value={created} />
        ) : null}
        {row.contactId ? (
          <FieldLine
            label={t("workspace.workflows.create_invite_output_contact_id")}
            value={<span className={getRunValueClassName("id")}>{row.contactId}</span>}
          />
        ) : null}
        {row.externalReference ? (
          <FieldLine
            label={t("workspace.workflows.create_invite_external_reference")}
            value={row.externalReference}
          />
        ) : null}
        <FieldLine
          label={t("workspace.workflows.create_invite_expires")}
          value={
            row.expiresAt
              ? formatInviteExpiresAt(row.expiresAt, i18n.language, timeZone)
              : t("workspace.workflows.create_invite_expires_never")
          }
        />
        {row.link ? (
          <FieldLine
            label={t("workspace.workflows.create_invite_output_link")}
            value={<span className={getRunValueClassName("link")}>{row.link}</span>}
          />
        ) : null}
        {row.embeddedData.length > 0 ? (
          <FieldLine
            label={t("workspace.workflows.create_invite_embedded_data")}
            value={row.embeddedData.map(([field, value]) => (
              <span key={field} className="block">
                {field}: {String(value)}
              </span>
            ))}
          />
        ) : null}
      </dl>
      <p className="text-xs text-slate-500">
        {isTestRun
          ? t("workspace.workflows.run_invite_test_run_note")
          : t("workspace.workflows.run_invite_link_note")}
      </p>
    </>
  );
};

/** A step's error; an unknown outcome is not a failure of the step: it says what may have happened. */
const StepError = ({
  error,
  outcomeUnknown,
}: {
  readonly error: string;
  readonly outcomeUnknown: boolean;
}) => (
  <p
    className={cn(
      "rounded-md px-3 py-2 text-xs",
      outcomeUnknown ? "bg-slate-100 text-slate-700" : "bg-red-50 text-red-700"
    )}>
    {error}
  </p>
);

/** What a step did, by its kind. */
const StepBody = ({ row }: { readonly row: TRunDetailStepRow }) => {
  switch (row.kind) {
    case "if_else":
      return <IfElseBody row={row} />;
    case "filter":
      return <FilterBody row={row} />;
    case "switch":
      return <SwitchBody row={row} />;
    case "send_email":
      return <SendEmailBody row={row} />;
    case "http_request":
      return <HttpRequestBody row={row} />;
    case "create_invite":
      return <CreateInviteBody row={row} isTestRun={row.badge === "would_create"} />;
    default:
      return null;
  }
};

const StepRow = ({ row, onSelect }: { readonly row: TRunDetailStepRow; readonly onSelect?: () => void }) => {
  const { t } = useTranslation();
  const title = row.label ?? getStepTypeLabel(row.stepType, t);
  const badge = getRunDetailBadge(row.badge, t);

  if (row.kind === "not_taken") {
    let branchText: string | null = null;
    if (row.branch) {
      branchText =
        row.branch === "then"
          ? t("workspace.workflows.run_step_on_then_branch")
          : t("workspace.workflows.run_step_on_else_branch");
    } else if (row.switchBranch) {
      branchText = t("workspace.workflows.run_step_on_branch", {
        name: getSwitchBranchLabel(row.switchBranch, t),
      });
    }
    return (
      <RowFrame
        position={row.position}
        title={title}
        duration={null}
        badge={badge}
        isMuted
        onSelect={onSelect}>
        {branchText ? <p className="text-xs text-slate-500">{branchText}</p> : null}
      </RowFrame>
    );
  }

  return (
    <RowFrame position={row.position} title={title} duration={row.duration} badge={badge} onSelect={onSelect}>
      {row.error ? <StepError error={row.error} outcomeUnknown={row.badge === "outcome_unknown"} /> : null}
      <StepBody row={row} />
    </RowFrame>
  );
};

interface RunDetailRowProps {
  row: TRunDetailRow;
  /** Shown on the trigger row of a response-completed run, which has no payload. */
  responseId: string | null;
  /** Under the trigger's payload or response: what to do with it (the Runs view's "Use as test input"). */
  triggerAction?: React.ReactNode;
  /** Makes the row's title open that step (the Runs view's run summary). */
  onSelect?: () => void;
}

/** A Schedule run's firing: the scheduled time and date its steps read (ADR 0086). */
const ScheduleTriggerBody = ({
  schedule,
}: {
  readonly schedule: NonNullable<TRunDetailTriggerRow["schedule"]>;
}) => {
  const { t } = useTranslation();
  return (
    <dl className="flex flex-col gap-1">
      <FieldLine
        label={t("workspace.workflows.run_scheduled_time")}
        value={<span className="font-mono">{schedule.scheduledAt}</span>}
      />
      <FieldLine
        label={t("workspace.workflows.run_scheduled_date")}
        value={<span className="font-mono">{schedule.date}</span>}
      />
    </dl>
  );
};

/** One row of run detail: the trigger with what started the run, or a step with its result. */
export const RunDetailRow = ({ row, responseId, triggerAction, onSelect }: Readonly<RunDetailRowProps>) => {
  const { t } = useTranslation();
  if (row.kind !== "trigger") return <StepRow row={row} onSelect={onSelect} />;
  return (
    <RowFrame
      position={1}
      title={getWorkflowTriggerTypeLabel(row.triggerType, t)}
      duration={null}
      badge={getRunDetailBadge("succeeded", t)}
      onSelect={onSelect}>
      {row.payload ? <RunJsonCode value={row.payload} /> : null}
      {row.schedule ? <ScheduleTriggerBody schedule={row.schedule} /> : null}
      {!row.payload && responseId ? (
        <p className="text-xs text-slate-600">
          {t("workspace.workflows.run_trigger_response", { responseId })}
        </p>
      ) : null}
      {triggerAction}
    </RowFrame>
  );
};

interface RunDetailStepsProps {
  rows: TRunDetailRow[];
  /** Shown on the trigger row of a response-completed run, which has no payload. */
  responseId: string | null;
  /** Makes each row's title open its step; the trigger passes null. */
  onSelectStep?: (stepId: string | null) => void;
}

/** Run detail's numbered list (mock screens 7–9): the trigger, then each step. */
export const RunDetailSteps = ({ rows, responseId, onSelectStep }: Readonly<RunDetailStepsProps>) => (
  <ol className="flex flex-col gap-3">
    {rows.map((row) => (
      <RunDetailRow
        key={row.stepId ?? "trigger"}
        row={row}
        responseId={responseId}
        onSelect={onSelectStep ? () => onSelectStep(row.stepId) : undefined}
      />
    ))}
  </ol>
);
