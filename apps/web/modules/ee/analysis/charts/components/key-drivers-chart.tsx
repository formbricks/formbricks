"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import type { TChartQuery } from "@formbricks/types/analysis";
import { useOptionalWorkspaceContext } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import type { TV3KeyDrivers } from "@/app/api/v3/charts/lib/resources";
import { cn } from "@/lib/cn";
import { ChartEmptyState } from "@/modules/ee/analysis/charts/components/chart-empty-state";
import {
  TopicPickHint,
  TopicPickTrigger,
  useTopicPickField,
} from "@/modules/ee/analysis/charts/components/topic-pick";
import { CHART_SCALE_GREEN, CHART_SCALE_RED } from "@/modules/ee/analysis/charts/lib/chart-utils";
import { formatImpact } from "@/modules/ee/analysis/charts/lib/impact-format";
import {
  getKeyDriversEmptyReason,
  getKeyDriversTexts,
} from "@/modules/ee/analysis/charts/lib/key-drivers-texts";
import { formatMeasureValue } from "@/modules/ee/analysis/charts/lib/measure-format";
import {
  DRIVER_SCORES,
  IMPACT_COLUMN,
  readKeyDriversQuery,
} from "@/modules/ee/analysis/lib/key-drivers/query";
import { getTranslatedFieldLabel } from "@/modules/ee/analysis/lib/schema-definition";
import { isSubtopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { getUnifySectionHref } from "@/modules/ee/unify-feedback/lib/unify-hrefs";
import { Tooltip, TooltipContent, TooltipProvider } from "@/modules/ui/components/tooltip";
import { useOptionalFeatureAccess } from "@/modules/upsell/components/feature-upsell-context";

interface KeyDriversChartProps {
  data: TChartDataRow[];
  query: TChartQuery;
  keyDrivers: TV3KeyDrivers;
  canGenerateTopics?: boolean;
}

/** The widest bar, as a share of its half: what is left holds the value printed beside it. */
const WIDEST_BAR_PERCENT = 70;
const NAME_WIDTH = "w-28 shrink-0 sm:w-36";

/** To where Topics are generated, for an organization that can: others would be sent to a 404. */
const TopicsLink = () => {
  const { t } = useTranslation();
  const workspaceId = useOptionalWorkspaceContext()?.workspace.id;
  const hasTopics = useOptionalFeatureAccess("topic-labeling") === "on";
  if (!workspaceId || !hasTopics) return null;
  return (
    <Link className="font-medium underline" href={getUnifySectionHref(workspaceId, "taxonomy")}>
      {t("workspace.analysis.charts.topics_empty_state_link")}
    </Link>
  );
};

/**
 * Per Topic or Subtopic, how many points it moves NPS or CSAT (ENG-8565): bars either side of zero, the one
 * that costs the most first.
 */
export function KeyDriversChart({
  data,
  query,
  keyDrivers,
  canGenerateTopics = false,
}: Readonly<KeyDriversChartProps>) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const drivers = readKeyDriversQuery(query);
  const pick = useTopicPickField(drivers?.dimension);
  if (!drivers) return null;

  const { family, answers } = DRIVER_SCORES[drivers.score];
  const isSubtopic = isSubtopicDimensionId(drivers.dimension);
  const texts = getKeyDriversTexts(t, { family, isSubtopic, count: keyDrivers.minimumAnswers });
  if (data.length === 0) {
    return (
      <ChartEmptyState
        fitContainer
        message={getKeyDriversEmptyReason(t, texts, keyDrivers)}
        action={!keyDrivers.hasTopics && canGenerateTopics && <TopicsLink />}
      />
    );
  }

  const impacts = data.map((row) => Number(row[IMPACT_COLUMN]));
  const widest = Math.max(...impacts.map(Math.abs));
  const picked = new Set(keyDrivers.pickedTopics);

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 pb-1 text-[11px] leading-4 text-slate-400">
        <span className={cn(NAME_WIDTH, "truncate")}>{texts.header}</span>
        <span className="grid min-w-0 flex-1 grid-cols-2">
          <span className="truncate pr-1.5 text-right">
            {t("workspace.analysis.charts.key_drivers_pulls_down")}
          </span>
          <span className="truncate pl-1.5">{t("workspace.analysis.charts.key_drivers_lifts_up")}</span>
        </span>
      </div>
      <TooltipProvider>
        {/* Widened by the rows' own padding, so a highlight has room and the names still line up with the header. */}
        <ul className="-mx-2 min-h-0 flex-1 space-y-2 overflow-y-auto text-xs">
          {data.map((row, index) => {
            const topic = String(row[drivers.dimension]);
            const isPicked = picked.has(topic);
            const points = t("workspace.analysis.charts.comparison_points", {
              amount: formatImpact(impacts[index], locale),
            });
            const count = Number(row[answers]);
            const records = t("workspace.analysis.charts.record_count", { count });
            return (
              <li key={topic}>
                <Tooltip>
                  <TopicPickTrigger
                    field={pick}
                    value={topic}
                    aria-label={`${topic}: ${points}, ${records}`}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-0.5 focus-visible:ring-2 focus-visible:ring-brand-dark focus-visible:outline-hidden focus-visible:ring-inset",
                      pick ? "cursor-pointer hover:bg-slate-50" : "cursor-default",
                      isPicked && "bg-slate-100 ring-1 ring-slate-300 ring-inset"
                    )}>
                    <span
                      className={cn(
                        NAME_WIDTH,
                        "line-clamp-2 text-left leading-tight break-words text-slate-700",
                        isPicked && "font-semibold text-slate-900"
                      )}>
                      {topic}{" "}
                      <span className="font-normal text-slate-400 tabular-nums">
                        {formatMeasureValue(answers, count, locale)}
                      </span>
                    </span>
                    <ImpactBar
                      impact={impacts[index]}
                      width={widest > 0 ? (Math.abs(impacts[index]) / widest) * WIDEST_BAR_PERCENT : 0}
                      points={points}
                      isDimmed={picked.size > 0 && !isPicked}
                    />
                  </TopicPickTrigger>
                  <TooltipContent>
                    <p className="font-medium">{topic}</p>
                    <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 tabular-nums">
                      <dt className="text-slate-300">{t("workspace.analysis.charts.key_drivers_impact")}</dt>
                      <dd className="text-right">{points}</dd>
                      <dt className="text-slate-300">{getTranslatedFieldLabel(drivers.score, t)}</dt>
                      <dd className="text-right">
                        {formatMeasureValue(drivers.score, row[drivers.score], locale)}
                      </dd>
                    </dl>
                    <p className="mt-1 text-slate-300 tabular-nums">{records}</p>
                    {pick && <TopicPickHint isPicked={pick.isPicked(topic)} />}
                  </TooltipContent>
                </Tooltip>
              </li>
            );
          })}
        </ul>
      </TooltipProvider>
      <p className="mt-2 shrink-0 text-[11px] leading-4 text-slate-400">{texts.footer}</p>
    </div>
  );
}

/** One bar left or right of the zero line, with its value beside it. */
const ImpactBar = ({
  impact,
  width,
  points,
  isDimmed,
}: Readonly<{ impact: number; width: number; points: string; isDimmed: boolean }>) => {
  const isNegative = impact < 0;
  return (
    <span className="relative grid min-h-5 min-w-0 flex-1 grid-cols-2 items-center self-stretch">
      {/* Reaches through the gap between two rows, so the zero line reads as one. */}
      <span className="absolute -inset-y-1.5 left-1/2 w-px bg-slate-400" />
      <span
        className={cn(
          "flex h-5 min-w-0 items-center",
          isNegative ? "col-start-1 flex-row-reverse" : "col-start-2"
        )}>
        <span
          className={cn("h-full rounded-sm", isDimmed && "opacity-40")}
          style={{
            width: `${width}%`,
            backgroundColor: isNegative ? CHART_SCALE_RED : CHART_SCALE_GREEN,
          }}
        />
        <span className="text-foreground px-1.5 text-[11px] whitespace-nowrap tabular-nums">{points}</span>
      </span>
    </span>
  );
};
