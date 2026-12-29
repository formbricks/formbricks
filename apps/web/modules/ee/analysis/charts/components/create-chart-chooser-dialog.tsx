"use client";

import { LockIcon, PlusIcon } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getAIUnavailableMessage } from "@/lib/ai/availability";
import type { TAIUnavailableReason } from "@/lib/ai/service";
import { cn } from "@/lib/cn";
import {
  CHART_PRESET_IDS,
  type TChartPresetId,
  getChartPresetCopy,
  isTopicPreset,
} from "@/modules/ee/analysis/charts/lib/chart-presets";
import {
  CHART_BRAND_DARK,
  CHART_MEASURE_COLORS,
  CHART_VALUE_BAND_COLORS,
} from "@/modules/ee/analysis/charts/lib/chart-utils";
import { AiIcon } from "@/modules/ui/components/ai";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface CreateChartChooserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The directory the chart will read from, named under the title. */
  directoryName?: string;
  /** The dataset's questions, embedded data and Topics are on their way; the starters that name them wait. */
  isDatasetLoading: boolean;
  /** False once the dataset is known to have no Topics to chart. */
  hasTopics: boolean;
  /** Whether the organization has Topics at all; without them their starters are not shown. */
  offersTopics: boolean;
  onPreset: (presetId: TChartPresetId) => void;
  onBlank: () => void;
  onDescribe: () => void;
  isAIAvailable?: boolean;
  aiUnavailableReason?: TAIUnavailableReason;
}

const CARD_CLASS =
  "flex rounded-lg border border-slate-200 bg-white text-left transition-colors hover:border-slate-300 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-50 disabled:hover:border-slate-200 disabled:hover:bg-white";

const LineThumbnail = () => (
  <svg viewBox="0 0 96 48" className="h-12 w-full" aria-hidden="true">
    <line x1="4" y1="24" x2="92" y2="24" className="stroke-slate-200" strokeWidth="1" />
    <polyline
      points="4,30 18,22 30,26 44,14 58,18 72,10 92,14"
      fill="none"
      stroke={CHART_VALUE_BAND_COLORS.positive}
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

// A three-slice donut in the band colors, drawn as dashed circles: 55% / 28% / 17%.
const DonutThumbnail = () => {
  const circumference = 2 * Math.PI * 16;
  const slices = [
    { share: 0.55, color: CHART_VALUE_BAND_COLORS.positive },
    { share: 0.28, color: CHART_VALUE_BAND_COLORS.neutral },
    { share: 0.17, color: CHART_VALUE_BAND_COLORS.negative },
  ];
  let offset = 0;
  return (
    <svg viewBox="0 0 96 48" className="h-12 w-full" aria-hidden="true">
      <g transform="rotate(-90 48 24)">
        {slices.map(({ share, color }) => {
          const length = share * circumference;
          const circle = (
            <circle
              key={color}
              cx="48"
              cy="24"
              r="16"
              fill="none"
              stroke={color}
              strokeWidth="8"
              strokeDasharray={`${Math.max(length - 1.5, 0)} ${circumference}`}
              strokeDashoffset={-offset}
            />
          );
          offset += length;
          return circle;
        })}
      </g>
    </svg>
  );
};

const KeyDriversThumbnail = () => (
  <svg viewBox="0 0 96 48" className="h-12 w-full" aria-hidden="true">
    <rect x="16" y="6" width="32" height="8" rx="1.5" fill={CHART_VALUE_BAND_COLORS.negative} />
    <rect x="34" y="20" width="14" height="8" rx="1.5" fill={CHART_VALUE_BAND_COLORS.negative} />
    <rect x="48" y="34" width="26" height="8" rx="1.5" fill={CHART_VALUE_BAND_COLORS.positive} />
    <line x1="48" y1="2" x2="48" y2="46" className="stroke-slate-400" strokeWidth="1" />
  </svg>
);

const TableThumbnail = () => (
  <svg viewBox="0 0 96 48" className="h-12 w-full" aria-hidden="true">
    {[8, 20, 32].map((y) => (
      <g key={y} className="fill-slate-300">
        <rect x="8" y={y} width="16" height="6" rx="1.5" />
        <rect x="30" y={y} width="40" height="6" rx="1.5" />
        <rect x="76" y={y} width="12" height="6" rx="1.5" fill={CHART_BRAND_DARK} />
      </g>
    ))}
  </svg>
);

const StackedBarsThumbnail = () => (
  <svg viewBox="0 0 96 48" className="h-12 w-full" aria-hidden="true">
    {[
      { y: 6, parts: [40, 16, 24] },
      { y: 20, parts: [22, 12, 28] },
      { y: 34, parts: [26, 8, 10] },
    ].map(({ y, parts: [positive, neutral, negative] }) => (
      <g key={y}>
        <rect x="8" y={y} width={positive} height="8" fill={CHART_VALUE_BAND_COLORS.positive} />
        <rect x={8 + positive} y={y} width={neutral} height="8" fill={CHART_VALUE_BAND_COLORS.neutral} />
        <rect
          x={8 + positive + neutral}
          y={y}
          width={negative}
          height="8"
          fill={CHART_VALUE_BAND_COLORS.negative}
        />
      </g>
    ))}
  </svg>
);

const MatrixThumbnail = () => (
  <svg viewBox="0 0 96 48" className="h-12 w-full" aria-hidden="true">
    {[
      [0.9, 0.35, 0.6],
      [0.3, 0.75, 0.15],
      [0.5, 0.2, 0.45],
    ].map((row, y) =>
      row.map((opacity, x) => (
        <rect
          key={`${x}-${opacity}`}
          x={14 + x * 23}
          y={4 + y * 14}
          width="22"
          height="13"
          fill={CHART_BRAND_DARK}
          fillOpacity={opacity}
        />
      ))
    )}
  </svg>
);

const TopicLinesThumbnail = () => (
  <svg viewBox="0 0 96 48" className="h-12 w-full" aria-hidden="true">
    {[
      "4,34 22,28 40,30 58,18 76,20 92,10",
      "4,16 22,20 40,14 58,24 76,28 92,26",
      "4,42 22,38 40,40 58,36 76,38 92,34",
    ].map((points, index) => (
      <polyline
        key={points}
        points={points}
        fill="none"
        stroke={CHART_MEASURE_COLORS[index]}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ))}
  </svg>
);

const PRESET_THUMBNAILS: Record<TChartPresetId, ComponentType> = {
  nps_over_time: LineThumbnail,
  nps_breakdown: DonutThumbnail,
  csat_over_time: LineThumbnail,
  csat_breakdown: DonutThumbnail,
  nps_drivers: KeyDriversThumbnail,
  latest_comments: TableThumbnail,
  topics_by_sentiment: StackedBarsThumbnail,
  topics_by_segment: MatrixThumbnail,
  topics_over_time: TopicLinesThumbnail,
};

interface PresetCardProps {
  id: TChartPresetId;
  name: string;
  description: string;
  onClick: () => void;
  disabled: boolean;
  /** Cannot be picked at all, as its tooltip says; not only while something loads. */
  isLocked: boolean;
}

const PresetCard = ({ id, name, description, onClick, disabled, isLocked }: Readonly<PresetCardProps>) => {
  const Thumbnail = PRESET_THUMBNAILS[id];
  return (
    <Button
      type="button"
      variant="outline"
      onClick={onClick}
      disabled={disabled}
      className="size-full flex-col items-start justify-start gap-3 p-3 text-left font-normal whitespace-normal [&_svg]:h-12 [&_svg]:w-full">
      <span className="w-full rounded-md bg-slate-50 px-2 py-1.5">
        <Thumbnail />
      </span>
      <span>
        <span className="flex items-center gap-1.5 text-sm font-medium text-slate-800">
          {isLocked && <LockIcon className="size-3.5! shrink-0" aria-hidden="true" />}
          {name}
        </span>
        <span className="block text-xs text-slate-500">{description}</span>
      </span>
    </Button>
  );
};

interface WideCardProps {
  icon: ReactNode;
  title: string;
  hint: string;
  onClick: () => void;
  disabled?: boolean;
}

const WideCard = ({ icon, title, hint, onClick, disabled }: Readonly<WideCardProps>) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    className={cn(CARD_CLASS, "w-full items-center gap-3 p-4")}>
    <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-700">
      {icon}
    </span>
    <span className="min-w-0">
      <span className="block text-sm font-medium text-slate-800">{title}</span>
      <span className="block text-xs text-slate-500">{hint}</span>
    </span>
  </button>
);

/**
 * The first step of making a chart: start from a metric that opens the builder already configured,
 * from a blank builder, or from a prompt. Picking a card is the action — there is nothing to confirm.
 */
export function CreateChartChooserDialog({
  open,
  onOpenChange,
  directoryName,
  isDatasetLoading,
  hasTopics,
  offersTopics,
  onPreset,
  onBlank,
  onDescribe,
  isAIAvailable,
  aiUnavailableReason,
}: Readonly<CreateChartChooserDialogProps>) {
  const { t } = useTranslation();

  const presetCopy = getChartPresetCopy(t);

  // AI off with no reason to give (nothing the viewer could change) hides the card; with a reason it
  // stays visible but disabled, and says why.
  const isAIOff = isAIAvailable === false;
  const showDescribe = !isAIOff || Boolean(aiUnavailableReason);
  const describeCard = (
    <WideCard
      icon={<AiIcon />}
      title={t("workspace.analysis.charts.describe_it")}
      hint={t("workspace.analysis.charts.describe_it_hint")}
      onClick={onDescribe}
      disabled={isAIOff}
    />
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent width="wide">
        <DialogHeader>
          <DialogTitle>{t("workspace.analysis.charts.create_chart_chooser_title")}</DialogTitle>
          {directoryName && <DialogDescription>{directoryName}</DialogDescription>}
        </DialogHeader>
        <DialogBody className="space-y-5">
          <section aria-labelledby="chart-chooser-metrics" className="space-y-3">
            <div>
              <h3 id="chart-chooser-metrics" className="text-sm font-medium text-slate-800">
                {t("workspace.analysis.charts.start_from_metric")}
              </h3>
              <p className="text-xs text-slate-500">
                {t("workspace.analysis.charts.start_from_metric_hint")}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              {CHART_PRESET_IDS.filter((id) => offersTopics || !isTopicPreset(id)).map((id) => {
                const lacksTopics = isTopicPreset(id) && !hasTopics;
                const waits = isDatasetLoading && (isTopicPreset(id) || id === "latest_comments");
                return (
                  <TooltipRenderer
                    key={id}
                    shouldRender={lacksTopics}
                    focusableTrigger
                    triggerClass="block h-full"
                    tooltipContent={t("workspace.analysis.charts.key_drivers_no_topics")}>
                    <PresetCard
                      id={id}
                      {...presetCopy[id]}
                      disabled={lacksTopics || waits}
                      isLocked={lacksTopics}
                      onClick={() => onPreset(id)}
                    />
                  </TooltipRenderer>
                );
              })}
            </div>
          </section>
          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-5 md:grid-cols-2">
            <WideCard
              icon={<PlusIcon className="size-4" />}
              title={t("workspace.analysis.charts.blank_chart")}
              hint={t("workspace.analysis.charts.blank_chart_hint")}
              onClick={onBlank}
            />
            {showDescribe &&
              (isAIOff ? (
                <TooltipRenderer
                  tooltipContent={getAIUnavailableMessage(aiUnavailableReason, t)}
                  triggerClass="block">
                  {describeCard}
                </TooltipRenderer>
              ) : (
                describeCard
              ))}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
