"use client";

import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { MAX_KEY_DRIVERS_MINIMUM_ANSWERS, type TChartConfig } from "@formbricks/types/analysis";
import {
  ChartFiltersSection,
  ChartTimeSection,
} from "@/modules/ee/analysis/charts/components/chart-narrowing-sections";
import { TopicsAvailabilityAlert } from "@/modules/ee/analysis/charts/components/topics-availability-alert";
import {
  type ChartBuilderFormProps,
  useChartAutoRun,
} from "@/modules/ee/analysis/charts/hooks/use-chart-auto-run";
import { useDatasetChartFields } from "@/modules/ee/analysis/charts/hooks/use-dataset-chart-fields";
import {
  type TKeyDriversBuilderState,
  buildKeyDriversQuery,
  isKeyDriversStateComplete,
  parseKeyDriversState,
  toKeyDriversQueryJson,
} from "@/modules/ee/analysis/charts/lib/key-drivers-builder";
import { getKeyDriversTexts } from "@/modules/ee/analysis/charts/lib/key-drivers-texts";
import {
  DEFAULT_MINIMUM_ANSWERS,
  DRIVER_DIMENSION_IDS,
  DRIVER_SCORES,
  DRIVER_SCORE_IDS,
} from "@/modules/ee/analysis/lib/key-drivers/query";
import { getTranslatedFieldLabel } from "@/modules/ee/analysis/lib/schema-definition";
import { isSubtopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import { FormDescription } from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

interface KeyDriversBuilderProps extends ChartBuilderFormProps {
  config: TChartConfig;
  onConfigChange: (config: TChartConfig) => void;
}

/** The rail of a Key drivers chart: the score, what splits it, the minimum, and the filters every chart has. */
export function KeyDriversBuilder({ config, onConfigChange, ...props }: Readonly<KeyDriversBuilderProps>) {
  const { t } = useTranslation();
  const { workspaceId, feedbackDirectoryId, initialQuery } = props;
  const [state, setState] = useState(() => parseKeyDriversState(initialQuery));
  const datasetFields = useDatasetChartFields(workspaceId, feedbackDirectoryId);
  const currentQuery = useMemo(() => buildKeyDriversQuery(state), [state]);
  const update = (change: Partial<TKeyDriversBuilderState>) =>
    setState((previous) => ({ ...previous, ...change }));
  const minimumAnswers = config.minimumAnswers ?? DEFAULT_MINIMUM_ANSWERS;
  const texts = getKeyDriversTexts(t, {
    family: DRIVER_SCORES[state.score].family,
    isSubtopic: isSubtopicDimensionId(state.dimension),
    count: minimumAnswers,
  });

  useChartAutoRun({
    ...props,
    currentQuery,
    config: { minimumAnswers },
    isComplete: isKeyDriversStateComplete(state),
    toComparableJson: toKeyDriversQueryJson,
    toAdoptedJson: toKeyDriversQueryJson,
    onInitialQuery: (query) => setState(parseKeyDriversState(query)),
  });

  return (
    <div className="space-y-4">
      <OneOfSelect
        label={t("workspace.analysis.charts.measures")}
        value={state.score}
        options={DRIVER_SCORE_IDS.map((id) => ({ id, label: getTranslatedFieldLabel(id, t) }))}
        onChange={(score) => update({ score })}
      />
      <div className="space-y-3">
        <OneOfSelect
          label={t("workspace.analysis.charts.group_by")}
          value={state.dimension}
          options={DRIVER_DIMENSION_IDS.map((id) => ({
            id,
            label: isSubtopicDimensionId(id)
              ? t("workspace.analysis.charts.key_drivers_by_subtopic")
              : t("workspace.analysis.charts.key_drivers_by_topic"),
          }))}
          onChange={(dimension) => update({ dimension })}
        />
        <TopicsAvailabilityAlert
          isEmpty={feedbackDirectoryId !== null && datasetFields.topicsStatus === "inactive"}
          isUnavailable={datasetFields.topicsStatus === "unavailable"}
          workspaceId={workspaceId}
        />
      </div>
      <MinimumAnswersField
        label={texts.minimumLabel}
        help={texts.minimumHelp}
        value={minimumAnswers}
        onChange={(value) => onConfigChange({ ...config, minimumAnswers: value })}
      />
      <div className="space-y-1">
        <ChartFiltersSection
          workspaceId={workspaceId}
          feedbackDirectoryId={feedbackDirectoryId}
          datasetFields={datasetFields}
          selectedMeasures={[state.score]}
          filters={state.filters}
          filterLogic={state.filterLogic}
          onFiltersChange={(filters) => update({ filters })}
          onFilterLogicChange={(filterLogic) => update({ filterLogic })}
        />
        <ChartTimeSection
          canGroup={false}
          timeDimension={state.timeDimension}
          onTimeDimensionChange={(timeDimension) => update({ timeDimension })}
        />
      </div>
    </div>
  );
}

const OneOfSelect = ({
  label,
  value,
  options,
  onChange,
}: Readonly<{
  label: string;
  value: string;
  options: { id: string; label: string }[];
  onChange: (value: string) => void;
}>) => {
  const id = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-sm">
        {label}
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="bg-white">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
};

const readMinimum = (text: string): number | null => {
  const value = Number(text);
  const isAllowed = Number.isInteger(value) && value >= 1 && value <= MAX_KEY_DRIVERS_MINIMUM_ANSWERS;
  return isAllowed ? value : null;
};

/** Applies each number as it is typed; a text that is none goes back to the last one on leaving the field. */
const MinimumAnswersField = ({
  label,
  help,
  value,
  onChange,
}: Readonly<{ label: string; help: string; value: number; onChange: (value: number) => void }>) => {
  const id = useId();
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const isInvalid = draft !== null && readMinimum(draft) === null;
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-sm">
        {label}
      </Label>
      <FormDescription id={`${id}-help`}>{help}</FormDescription>
      <Input
        id={id}
        type="number"
        min={1}
        max={MAX_KEY_DRIVERS_MINIMUM_ANSWERS}
        step={1}
        className="bg-white"
        aria-describedby={`${id}-help`}
        isInvalid={isInvalid}
        value={draft ?? value}
        onChange={(event) => {
          setDraft(event.target.value);
          const minimum = readMinimum(event.target.value);
          if (minimum !== null) onChange(minimum);
        }}
        onBlur={() => setDraft(null)}
      />
      {isInvalid && (
        <p className="text-sm text-red-600">
          {t("workspace.analysis.charts.key_drivers_minimum_invalid", {
            max: MAX_KEY_DRIVERS_MINIMUM_ANSWERS,
          })}
        </p>
      )}
    </div>
  );
};
