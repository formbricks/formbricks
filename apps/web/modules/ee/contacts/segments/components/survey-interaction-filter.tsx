"use client";

import { LockIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  SURVEY_INTERACTION_OPERATORS,
  SURVEY_INTERACTION_TIME_UNITS,
  type TSegmentSurveyInteractionFilter,
  type TSegmentSurveyInteractionFilterValue,
  type TSurveyInteractionOperator,
  type TSurveyInteractionTimeUnit,
} from "@formbricks/types/segment";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import {
  getSelectableRuleSurveys,
  getSurveyInteractionRuleLock,
} from "@/modules/ee/contacts/segments/lib/survey-interaction-rule";
import {
  convertOperatorToText,
  updateSurveyInteractionValueInFilter,
  withFilterOperator,
} from "@/modules/ee/contacts/segments/lib/utils";
import { Badge } from "@/modules/ui/components/badge";
import { Input } from "@/modules/ui/components/input";
import { MultiSelect } from "@/modules/ui/components/multi-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useSegmentFilterSurveys } from "../hooks/use-segment-editor-options";
import {
  SegmentFilterItemConnector,
  SegmentFilterItemContextMenu,
  type TBaseFilterProps,
} from "./segment-filter";

type TSurveyInteractionFilterProps = TBaseFilterProps & {
  onAddFilterBelow: () => void;
  resource: TSegmentSurveyInteractionFilter;
};

export function SurveyInteractionFilter({
  connector,
  onAddFilterBelow,
  onCreateGroup,
  onDeleteFilter,
  onMoveFilter,
  resource,
  segment,
  setSegment,
  viewOnly,
}: Readonly<TSurveyInteractionFilterProps>) {
  const { t } = useTranslation();
  // Pin to the concrete value type: the filter's `value` field is inferred from a refined Zod schema,
  // which TypeScript does not treat as a plain (spreadable) object without this annotation.
  const value: TSegmentSurveyInteractionFilterValue = resource.value;
  // The workspace the editor is open in. A shared segment may have been made in another workspace of
  // the directory (decision 24), so `segment.workspaceId` is not the one whose surveys to pick from.
  const { workspace } = useWorkspace();
  const workspaceId = workspace?.id ?? segment.workspaceId ?? "";
  // The ids named when the filter loaded, so a selection change does not refetch.
  const [initialSurveyIds] = useState(value.surveyIds);
  // The workspace's surveys, loaded once so the "specific surveys" picker is ready the moment the user
  // switches scope, plus the named ids that are surveys of another workspace on the directory. Self-fetching
  // here avoids prop-drilling surveys through the four SegmentEditor render sites. Non-fatal on failure: the
  // picker just stays empty.
  const { data } = useSegmentFilterSurveys(workspaceId, initialSurveyIds);
  const surveys = data?.surveys ?? [];
  const otherWorkspaceSurveyIds = data?.otherWorkspaceSurveyIds ?? [];
  // ENG-7539: a rule naming surveys this viewer can't see is locked as a whole: it can only be removed
  // (`getSurveyInteractionRuleLock`).
  const {
    isLocked,
    hiddenSurveyCount,
    showsHiddenSurveysChip,
    showsMoreHiddenSurveysNote,
    needsSurveySelection,
  } = getSurveyInteractionRuleLock(value);
  const isDisabled = Boolean(viewOnly) || isLocked;
  // A survey's own private segment is titled with its id, and may name that survey even when Restricted.
  const ownSurveyId = segment.isPrivate ? segment.title : undefined;

  const commitValue = (newValue: TSegmentSurveyInteractionFilterValue) => {
    const updatedSegment = structuredClone(segment);
    if (updatedSegment.filters) {
      updateSurveyInteractionValueInFilter(updatedSegment.filters, resource.id, newValue);
    }
    setSegment(updatedSegment);
  };

  const updateOperatorInSegment = (newOperator: TSurveyInteractionOperator) => {
    setSegment(withFilterOperator(segment, resource.id, newOperator));
  };

  const operatorArr = SURVEY_INTERACTION_OPERATORS.map((operator) => ({
    id: operator,
    name: convertOperatorToText(operator, t),
  }));

  const getTimeUnitLabel = (unit: TSurveyInteractionTimeUnit, amount: number) => {
    const isSingular = amount === 1;
    switch (unit) {
      case "days":
        return isSingular ? t("workspace.segments.time_unit_day") : t("workspace.segments.time_unit_days");
      case "weeks":
        return isSingular ? t("workspace.segments.time_unit_week") : t("workspace.segments.time_unit_weeks");
      case "months":
        return isSingular
          ? t("workspace.segments.time_unit_month")
          : t("workspace.segments.time_unit_months");
    }
    throw new Error("Unhandled survey interaction time unit", { cause: unit satisfies never });
  };

  // ENG-7539: a Restricted survey is offered only where it may be named (`getSelectableRuleSurveys`).
  const surveyOptions = [
    ...getSelectableRuleSurveys(surveys, { surveyIds: value.surveyIds, ownSurveyId }).map((survey) => ({
      // Name is the primary label (id beneath it as secondary); search matches both name and id.
      value: survey.id,
      label: survey.name || survey.id,
      description: survey.id,
    })),
    // A shared segment can name another workspace's survey (decision 24). It stays selected and
    // removable, under a fixed label: the caller may not see that survey, so its name is never shown.
    ...otherWorkspaceSurveyIds.map((surveyId) => ({
      value: surveyId,
      label: t("workspace.segments.survey_in_another_workspace"),
      description: surveyId,
    })),
  ];

  const handleAmountChange = (raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isNaN(parsed)) return;
    const clamped = Math.min(999, Math.max(1, parsed));
    commitValue({ ...value, within: { ...value.within, amount: clamped } });
  };

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex items-center gap-2">
        <SegmentFilterItemConnector
          connector={connector}
          filterId={resource.id}
          key={connector}
          segment={segment}
          setSegment={setSegment}
          viewOnly={viewOnly}
        />

        <Select
          disabled={isDisabled}
          onValueChange={(operator: TSurveyInteractionOperator) => {
            updateOperatorInSegment(operator);
          }}
          value={resource.qualifier.operator}>
          <SelectTrigger
            aria-label={t("workspace.segments.survey_interaction")}
            className="flex w-auto items-center justify-center bg-white whitespace-nowrap"
            hideArrow>
            <SelectValue placeholder={t("common.select")} />
          </SelectTrigger>

          <SelectContent>
            {operatorArr.map((operator) => (
              <SelectItem key={operator.id} value={operator.id}>
                {operator.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          disabled={isDisabled}
          onValueChange={(scope: "any" | "specific") => {
            commitValue({ ...value, surveyScope: scope });
          }}
          value={value.surveyScope}>
          <SelectTrigger
            aria-label={t("common.surveys")}
            className="flex w-auto items-center justify-center bg-white whitespace-nowrap"
            hideArrow>
            <SelectValue />
          </SelectTrigger>

          <SelectContent>
            <SelectItem value="any">{t("workspace.segments.any_survey")}</SelectItem>
            <SelectItem value="specific">{t("workspace.segments.specific_surveys")}</SelectItem>
          </SelectContent>
        </Select>

        <p className="whitespace-nowrap text-slate-600">{t("workspace.segments.within_last")}</p>

        <Input
          aria-label={t("workspace.segments.number")}
          className="h-9 w-16 bg-white"
          disabled={isDisabled}
          max={999}
          min={1}
          onChange={(e) => {
            if (isDisabled) return;
            handleAmountChange(e.target.value);
          }}
          step={1}
          type="number"
          value={value.within.amount}
        />

        <Select
          disabled={isDisabled}
          onValueChange={(unit: TSurveyInteractionTimeUnit) => {
            commitValue({ ...value, within: { ...value.within, unit } });
          }}
          value={value.within.unit}>
          <SelectTrigger
            aria-label={t("workspace.segments.period")}
            className="flex w-auto items-center justify-center bg-white whitespace-nowrap"
            hideArrow>
            <SelectValue>{getTimeUnitLabel(value.within.unit, value.within.amount)}</SelectValue>
          </SelectTrigger>

          <SelectContent>
            {SURVEY_INTERACTION_TIME_UNITS.map((unit) => (
              <SelectItem key={unit} value={unit}>
                {getTimeUnitLabel(unit, value.within.amount)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {isLocked ? (
          // ENG-7539: the reason the rule's controls are disabled, as the lock icon's tooltip (UI rules).
          <TooltipRenderer tooltipContent={t("workspace.segments.locked_rule_hint")} focusableTrigger>
            <LockIcon className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
            <span className="sr-only">{t("workspace.segments.locked_rule_hint")}</span>
          </TooltipRenderer>
        ) : null}

        <SegmentFilterItemContextMenu
          filterId={resource.id}
          onAddFilterBelow={onAddFilterBelow}
          onCreateGroup={onCreateGroup}
          onDeleteFilter={onDeleteFilter}
          onMoveFilter={onMoveFilter}
          viewOnly={viewOnly}
        />
      </div>

      {value.surveyScope === "specific" ? (
        <div className="ml-[48px] flex flex-col gap-1 rounded-lg border border-slate-300 bg-white p-3">
          <p className="text-xs font-medium text-slate-500">{t("common.surveys")}</p>
          {showsHiddenSurveysChip ? (
            <div>
              <Badge
                icon={<LockIcon aria-hidden="true" />}
                size="normal"
                text={t("workspace.segments.locked_rule_hidden_surveys", { count: hiddenSurveyCount })}
                type="gray"
              />
            </div>
          ) : (
            <MultiSelect
              disabled={viewOnly}
              // ENG-7539: a locked rule's visible surveys are shown, not edited; it can only be removed.
              readOnly={isLocked}
              onChange={(selected) => {
                commitValue({ ...value, surveyIds: selected });
              }}
              options={surveyOptions}
              placeholder={t("common.select")}
              value={value.surveyIds}
            />
          )}
          {showsMoreHiddenSurveysNote ? (
            <p className="text-xs text-slate-500">
              {t("workspace.segments.locked_rule_more_hidden_surveys", { count: hiddenSurveyCount })}
            </p>
          ) : null}
          {needsSurveySelection ? (
            <p className="text-xs text-red-500">{t("workspace.segments.select_at_least_one_survey")}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
