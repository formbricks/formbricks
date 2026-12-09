"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { WORKFLOW_CREATE_INVITE_LIMITS } from "@formbricks/workflows";
import type { TCreateInviteCardProps } from "@/modules/ee/workflows/components/inspector/create-invite-card-props";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import { WorkflowVariableInput } from "@/modules/ee/workflows/components/inspector/workflow-variable-input";
import { toExpiryDays } from "@/modules/ee/workflows/lib/create-invite-panel";
import { DateTimePicker } from "@/modules/ui/components/date-time-picker";
import { Input } from "@/modules/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { TabToggle } from "@/modules/ui/components/tab-toggle";

type TExpiryChoice = "never" | "afterDays" | "onDate";

const DEFAULT_EXPIRY_DAYS = 14;
const DAY_MS = 86_400_000;

/** A picked date's default: two weeks from now. */
const defaultExpiryDate = (): string => new Date(Date.now() + DEFAULT_EXPIRY_DAYS * DAY_MS).toISOString();

/**
 * The number of days, typed freely and clamped when the field is left: clamping on each keystroke would
 * turn a cleared field into 1, and typing 30 after it into 130.
 */
const ExpiryDaysInput = ({
  days,
  disabled,
  ariaLabel,
  onCommit,
}: Readonly<{ days: number; disabled: boolean; ariaLabel: string; onCommit: (days: number) => void }>) => {
  // What the user is typing, until the field is left; null shows the stored number.
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    const next = draft === null ? null : toExpiryDays(draft);
    setDraft(null);
    if (next !== null && next !== days) onCommit(next);
  };

  return (
    <Input
      type="number"
      min={WORKFLOW_CREATE_INVITE_LIMITS.minExpiryDays}
      max={WORKFLOW_CREATE_INVITE_LIMITS.maxExpiryDays}
      value={draft ?? String(days)}
      disabled={disabled}
      aria-label={ariaLabel}
      className="w-24"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
};

/**
 * The Create invite panel's Expires card: never, after a number of days, or on a date picked in the
 * organization's display time zone (`timeZone`) or read from a Variable.
 */
export const CreateInviteExpiryCard = ({
  node,
  isEditable,
  updateConfig,
  recallSource,
  problemText,
  timeZone,
}: Readonly<TCreateInviteCardProps & { timeZone: string }>) => {
  const { t, i18n } = useTranslation();
  const { expiry } = node.config;
  const expiryChoice: TExpiryChoice = expiry.type === "fromVariable" ? "onDate" : expiry.type;

  const renderAfterDays = (days: number) => (
    <div className="flex items-center gap-2">
      <ExpiryDaysInput
        days={days}
        disabled={!isEditable}
        ariaLabel={t("workspace.workflows.create_invite_expires_days")}
        onCommit={(next) => updateConfig({ expiry: { type: "afterDays", days: next } })}
      />
      <span className="text-sm text-slate-700">
        {t("workspace.workflows.create_invite_expires_days_after")}
      </span>
    </div>
  );

  const renderOnDate = (date: string) => {
    const dateError = problemText("expiry.date");
    const zoneNoteId = `workflow-invite-date-${node.id}-zone`;
    return (
      <>
        <DateTimePicker
          value={new Date(date)}
          timeZone={timeZone}
          locale={i18n.resolvedLanguage ?? i18n.language ?? "en-US"}
          disabled={!isEditable}
          error={dateError ?? undefined}
          label={t("workspace.workflows.create_invite_expires_pick")}
          aria-describedby={zoneNoteId}
          // Clearing the date leaves the invite without an expiry.
          onChange={(picked) =>
            updateConfig({
              expiry: picked ? { type: "onDate", date: picked.toISOString() } : { type: "never" },
            })
          }
        />
        <p id={zoneNoteId} className="text-xs text-slate-500">
          {t("workspace.workflows.create_invite_expires_time_zone", { timeZone })}
        </p>
      </>
    );
  };

  const renderFromVariable = (value: string) => (
    <>
      <WorkflowVariableInput
        value={value}
        disabled={!isEditable}
        placeholder={t("workspace.workflows.create_invite_expires_variable_placeholder")}
        aria-label={t("workspace.workflows.create_invite_expires_variable")}
        recallSource={recallSource}
        onChange={(next) => updateConfig({ expiry: { type: "fromVariable", value: next } })}
      />
      <p className="text-xs text-slate-500">{t("workspace.workflows.create_invite_expires_variable_help")}</p>
    </>
  );

  return (
    <InspectorCard
      title={t("workspace.workflows.create_invite_expires")}
      description={t("workspace.workflows.create_invite_expires_description")}>
      <Select
        value={expiryChoice}
        disabled={!isEditable}
        onValueChange={(choice) => {
          if (choice === "never") updateConfig({ expiry: { type: "never" } });
          else if (choice === "afterDays")
            updateConfig({ expiry: { type: "afterDays", days: DEFAULT_EXPIRY_DAYS } });
          else updateConfig({ expiry: { type: "onDate", date: defaultExpiryDate() } });
        }}>
        <SelectTrigger className="h-10 bg-white" aria-label={t("workspace.workflows.create_invite_expires")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="never">{t("workspace.workflows.create_invite_expires_never")}</SelectItem>
          <SelectItem value="afterDays">
            {t("workspace.workflows.create_invite_expires_after_days")}
          </SelectItem>
          <SelectItem value="onDate">{t("workspace.workflows.create_invite_expires_on_date")}</SelectItem>
        </SelectContent>
      </Select>
      {expiry.type === "afterDays" ? renderAfterDays(expiry.days) : null}
      {expiry.type === "onDate" || expiry.type === "fromVariable" ? (
        <TabToggle
          id={`workflow-invite-expiry-mode-${node.id}`}
          value={expiry.type}
          disabled={!isEditable}
          options={[
            { value: "onDate", label: t("workspace.workflows.create_invite_expires_pick") },
            { value: "fromVariable", label: t("workspace.workflows.create_invite_expires_variable") },
          ]}
          onChange={(mode) =>
            updateConfig({
              expiry:
                mode === "onDate"
                  ? { type: "onDate", date: defaultExpiryDate() }
                  : { type: "fromVariable", value: "" },
            })
          }
        />
      ) : null}
      {expiry.type === "onDate" ? renderOnDate(expiry.date) : null}
      {expiry.type === "fromVariable" ? renderFromVariable(expiry.value) : null}
    </InspectorCard>
  );
};
