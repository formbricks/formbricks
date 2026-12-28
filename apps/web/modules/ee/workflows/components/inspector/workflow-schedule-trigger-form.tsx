"use client";

import { useAtomValue } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type TWorkflowSchedule,
  type TWorkflowScheduleDay,
  type TWorkflowScheduleTriggerNode,
  WORKFLOW_SCHEDULE_DAYS,
  WORKFLOW_SCHEDULE_LIMITS,
  padClockNumber,
} from "@formbricks/workflows";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import {
  WorkflowFieldError,
  WorkflowFieldLabel,
} from "@/modules/ee/workflows/components/inspector/workflow-field";
import { useWorkflowNodeFieldFocus } from "@/modules/ee/workflows/hooks/use-workflow-node-field-focus";
import {
  formatNextRun,
  getScheduleMinuteMarks,
  getScheduleWithTime,
  getWeekdayOptions,
} from "@/modules/ee/workflows/lib/schedule-display";
import { workflowAtom } from "@/modules/ee/workflows/state/editor";
import { Button } from "@/modules/ui/components/button";
import { FormDescription } from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { TimeZoneCombobox } from "@/modules/ui/components/time-zone-combobox";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface WorkflowScheduleTriggerFormProps {
  node: TWorkflowScheduleTriggerNode;
  isEditable: boolean;
  onChange: (next: TWorkflowScheduleTriggerNode) => void;
}

// Leave room for one extra character so pasting "09:00 PM" cannot silently save "09:00".
const MAX_TIME_INPUT_LENGTH = 6;

const ScheduleTimeInput = ({
  id,
  schedule,
  disabled,
  onChange,
}: Readonly<{
  id: string;
  schedule: Extract<TWorkflowSchedule, { type: "days_of_week" }>;
  disabled: boolean;
  onChange: (next: TWorkflowSchedule) => void;
}>) => {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);

  // Complete times go straight to workflow autosave, even while the field still has focus.
  const handleChange = (text: string) => {
    const next = getScheduleWithTime(schedule, text);
    setDraft(next ? null : text);
    if (next && next.time !== schedule.time) onChange(next);
  };

  return (
    <div className="flex flex-col gap-2">
      <WorkflowFieldLabel htmlFor={id}>{t("workspace.workflows.schedule_at")}</WorkflowFieldLabel>
      <FormDescription id={`${id}-hint`}>
        {schedule.days.length === WORKFLOW_SCHEDULE_DAYS.length
          ? t("workspace.workflows.schedule_time_hint_daily")
          : t("workspace.workflows.schedule_time_hint")}
      </FormDescription>
      <Input
        id={id}
        type="text"
        autoComplete="off"
        spellCheck={false}
        maxLength={MAX_TIME_INPUT_LENGTH}
        className="h-10 w-32 bg-white"
        value={draft ?? schedule.time}
        disabled={disabled}
        aria-describedby={`${id}-hint`}
        onChange={(event) => handleChange(event.target.value)}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            setDraft(null);
          }
        }}
      />
    </div>
  );
};

/** What each kind starts with when the author picks it, keeping the fields that carry over. */
const DEFAULT_SCHEDULES: Record<TWorkflowSchedule["type"], TWorkflowSchedule> = {
  every_n_minutes: { type: "every_n_minutes", minutes: WORKFLOW_SCHEDULE_LIMITS.minuteIntervals[0] },
  every_hour: { type: "every_hour", minute: 0 },
  days_of_week: { type: "days_of_week", days: ["mon"], time: "09:00" },
};

/**
 * The Schedule trigger's panel (spec 5.4, ENG-7769 mock): a "Repeat" select with the three kinds and
 * the fields of the one picked, then the time zone, filled in with the organization's display time
 * zone. "Next run" is read from the API and shows only while the workflow is enabled.
 */
export const WorkflowScheduleTriggerForm = ({
  node,
  isEditable,
  onChange,
}: Readonly<WorkflowScheduleTriggerFormProps>) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const workflow = useAtomValue(workflowAtom);
  const { schedule, timeZone } = node.config;

  // Jump target of the problems dialog's "Choose at least one day of the week": the first day toggle.
  useWorkflowNodeFieldFocus({
    nodeId: node.id,
    resolveElement: (field) =>
      field === "schedule.days"
        ? document.querySelector<HTMLElement>(`[aria-labelledby="workflow-schedule-days-${node.id}"] button`)
        : document.getElementById(`workflow-schedule-kind-${node.id}`),
  });

  const setSchedule = (next: TWorkflowSchedule) =>
    onChange({ ...node, config: { ...node.config, schedule: next } });

  const toggleDay = (day: TWorkflowScheduleDay) => {
    if (schedule.type !== "days_of_week") return;
    const chosen = new Set(
      schedule.days.includes(day) ? schedule.days.filter((d) => d !== day) : [...schedule.days, day]
    );
    setSchedule({ ...schedule, days: WORKFLOW_SCHEDULE_DAYS.filter((d) => chosen.has(d)) });
  };

  const renderFields = () => {
    const { type } = schedule;
    switch (type) {
      case "every_n_minutes":
        return (
          <>
            <div className="flex flex-col gap-2">
              <WorkflowFieldLabel htmlFor={`workflow-schedule-minutes-${node.id}`}>
                {t("workspace.workflows.schedule_run_every")}
              </WorkflowFieldLabel>
              <div className="flex items-center gap-2">
                <Select
                  value={String(schedule.minutes)}
                  disabled={!isEditable}
                  onValueChange={(value) =>
                    setSchedule({ ...schedule, minutes: Number(value) as typeof schedule.minutes })
                  }>
                  <SelectTrigger id={`workflow-schedule-minutes-${node.id}`} className="h-10 w-24 bg-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WORKFLOW_SCHEDULE_LIMITS.minuteIntervals.map((minutes) => (
                      <SelectItem key={minutes} value={String(minutes)}>
                        {minutes}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-sm text-slate-700">
                  {t("workspace.workflows.schedule_minutes_unit")}
                </span>
              </div>
            </div>
            <p className="text-xs text-slate-500">
              {t("workspace.workflows.schedule_minutes_hint", {
                marks: getScheduleMinuteMarks(schedule.minutes),
              })}
            </p>
          </>
        );
      case "every_hour":
        return (
          <>
            <div className="flex flex-col gap-2">
              <WorkflowFieldLabel htmlFor={`workflow-schedule-minute-${node.id}`}>
                {t("workspace.workflows.schedule_at_minute")}
              </WorkflowFieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id={`workflow-schedule-minute-${node.id}`}
                  type="number"
                  min={0}
                  max={59}
                  step={1}
                  className="h-10 w-24 bg-white"
                  value={schedule.minute}
                  disabled={!isEditable}
                  onChange={(event) => {
                    const minute = Number(event.target.value);
                    // Only whole minutes 0 to 59 are kept; anything else leaves the stored minute alone.
                    if (Number.isInteger(minute) && minute >= 0 && minute <= 59)
                      setSchedule({ ...schedule, minute });
                  }}
                />
                <span className="text-sm text-slate-700">
                  {t("workspace.workflows.schedule_of_every_hour")}
                </span>
              </div>
            </div>
            <p className="text-xs text-slate-500">
              {t("workspace.workflows.schedule_hourly_hint", { minute: padClockNumber(schedule.minute) })}
            </p>
          </>
        );
      case "days_of_week": {
        const noDays = schedule.days.length === 0;
        const daysErrorId = `workflow-schedule-days-${node.id}-error`;
        return (
          <>
            <div className="flex flex-col gap-2">
              <WorkflowFieldLabel id={`workflow-schedule-days-${node.id}`} isRequired isInvalid={noDays}>
                {t("workspace.workflows.schedule_on")}
              </WorkflowFieldLabel>
              <fieldset
                aria-labelledby={`workflow-schedule-days-${node.id}`}
                aria-describedby={noDays ? daysErrorId : undefined}
                className="m-0 flex min-w-0 gap-1 border-0 p-0">
                {getWeekdayOptions(locale).map((day) => {
                  const isChosen = schedule.days.includes(day.value);
                  return (
                    <TooltipRenderer key={day.value} tooltipContent={day.long} triggerClass="flex flex-1">
                      <Button
                        type="button"
                        size="sm"
                        variant={isChosen ? "default" : "outline"}
                        className="h-9 flex-1 px-0 text-xs"
                        aria-pressed={isChosen}
                        aria-label={day.long}
                        disabled={!isEditable}
                        onClick={() => toggleDay(day.value)}>
                        {day.short}
                      </Button>
                    </TooltipRenderer>
                  );
                })}
              </fieldset>
              {noDays ? (
                <WorkflowFieldError id={daysErrorId}>
                  {t("workspace.workflows.schedule_days_error")}
                </WorkflowFieldError>
              ) : null}
            </div>
            <ScheduleTimeInput
              id={`workflow-schedule-time-${node.id}`}
              schedule={schedule}
              disabled={!isEditable}
              onChange={setSchedule}
            />
            <p className="text-xs text-slate-500">{t("workspace.workflows.schedule_dst_hint")}</p>
          </>
        );
      }
    }
    throw new Error("Unhandled workflow schedule type", { cause: type satisfies never });
  };

  const nextRunAt = workflow?.status === "enabled" ? workflow.nextRunAt : null;

  return (
    <div className="flex flex-col gap-3">
      <InspectorCard
        title={t("workspace.workflows.schedule_title")}
        description={t("workspace.workflows.schedule_card_description")}
        footer={
          nextRunAt ? (
            <>
              <span className="font-medium text-slate-800">{t("workspace.workflows.schedule_next_run")}</span>{" "}
              {formatNextRun(nextRunAt, timeZone, locale)} ({timeZone})
            </>
          ) : undefined
        }>
        <div className="flex flex-col gap-2">
          <WorkflowFieldLabel htmlFor={`workflow-schedule-kind-${node.id}`}>
            {t("workspace.workflows.schedule_repeat")}
          </WorkflowFieldLabel>
          <Select
            value={schedule.type}
            disabled={!isEditable}
            onValueChange={(type) => {
              if (type !== schedule.type) setSchedule(DEFAULT_SCHEDULES[type as TWorkflowSchedule["type"]]);
            }}>
            <SelectTrigger id={`workflow-schedule-kind-${node.id}`} className="h-10 bg-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="every_n_minutes">
                {t("workspace.workflows.schedule_kind_every_n_minutes")}
              </SelectItem>
              <SelectItem value="every_hour">{t("workspace.workflows.schedule_kind_every_hour")}</SelectItem>
              <SelectItem value="days_of_week">
                {t("workspace.workflows.schedule_kind_days_of_week")}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {renderFields()}
      </InspectorCard>
      <InspectorCard
        title={t("workspace.workflows.schedule_time_zone")}
        description={t("workspace.workflows.schedule_time_zone_description")}>
        <TimeZoneCombobox
          id={`workflow-schedule-time-zone-${node.id}`}
          aria-label={t("workspace.workflows.schedule_time_zone")}
          value={timeZone}
          disabled={!isEditable}
          onChangeValue={(next) => onChange({ ...node, config: { ...node.config, timeZone: next } })}
        />
        <p className="text-xs text-slate-500">{t("workspace.workflows.schedule_time_zone_hint")}</p>
      </InspectorCard>
    </div>
  );
};
