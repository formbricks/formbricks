"use client";

import { useTranslation } from "react-i18next";
import { useOrganization } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { cn } from "@/lib/cn";
import { getReportingTimeZone } from "@/lib/date-ranges";
import { useWorkflowSurvey } from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import { formatInviteExpiresAt } from "@/modules/ee/workflows/lib/create-invite-panel";
import type {
  TRunDetailCreateInviteRow,
  TRunDetailSendEmailRow,
  TRunDetailTriggerRow,
} from "@/modules/ee/workflows/lib/run-detail-rows";
import { getRunValueClassName } from "@/modules/ee/workflows/lib/run-display";

const FieldLine = ({ label, value }: { readonly label: string; readonly value: React.ReactNode }) => (
  <div className="grid grid-cols-[7rem_1fr] gap-2 text-xs">
    <dt className="text-slate-500">{label}</dt>
    <dd className={cn("min-w-0 text-slate-800", getRunValueClassName("text"))}>{value}</dd>
  </div>
);

export const SendEmailBody = ({ row }: { readonly row: TRunDetailSendEmailRow }) => {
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

/**
 * A Create invite step (ADR 0081): the invite's ID as text with no link to it, the link with its token
 * masked for everyone alike, and what the step filled in. A Test run says what it would create.
 */
export const CreateInviteBody = ({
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

/** A Schedule run's firing: the scheduled time and date its steps read (ADR 0086). */
export const ScheduleTriggerBody = ({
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
