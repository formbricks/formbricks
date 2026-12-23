"use client";

import { ChartColumnIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { StatCard } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/stat-card";
import { cn } from "@/lib/cn";
import { formatStatsDay } from "@/lib/stats-range";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@/modules/ui/components/chart";
import { StatsRangeFilter } from "@/modules/ui/components/stats-range-filter";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/modules/ui/components/table";
import { useDistributionRangeStats } from "../hooks/use-distribution-stats";
import { formatStatsCount, formatStatsRate } from "../lib/stats-format";
import type { TDistributionNetworkStats, TDistributionRangeStatsResponse } from "../lib/stats-math";
import { SOCIAL_NETWORK_BRANDS } from "./social-share-buttons";

/**
 * Below this many opens in the range, a day's completion rate is one or two people: it jumps between 0% and
 * 100% and says nothing, so only the total is shown.
 */
const RATE_CHART_MIN_OPENS = 50;

const SECTION = "rounded-xl border border-slate-200 bg-white p-5 shadow-xs";

/**
 * A distribution's numbers on its page (spec "Numbers"): a date range, the Summary page's stat cards for
 * opens, responses and completion rate, a chart of opens and responses per day, one of the completion rate
 * once there are enough opens, and a Social post's numbers per network.
 */
export const DistributionStats = ({
  surveyId,
  distributionId,
}: Readonly<{ surveyId: string; distributionId: string }>) => {
  const { t } = useTranslation();
  const { stats, selection, range, now, select } = useDistributionRangeStats({ surveyId, distributionId });

  return (
    <section aria-label={t("workspace.surveys.distributions.stats.title")} className="space-y-4">
      <StatsRangeFilter selection={selection} range={range} now={now} onChange={select} />
      <DistributionStatsBody stats={stats} />
    </section>
  );
};

/** The numbers once they arrive, an error with a retry, or the cards loading. */
const DistributionStatsBody = ({
  stats,
}: Readonly<{ stats: ReturnType<typeof useDistributionRangeStats>["stats"] }>) => {
  const { t } = useTranslation();
  if (stats.data) {
    return <DistributionStatsContent stats={stats.data} isUpdating={stats.isPlaceholderData} />;
  }
  if (stats.isError) {
    return (
      <div className="flex w-full flex-col items-center justify-center gap-4 py-10 text-slate-600">
        <p>{getV3ApiErrorMessage(stats.error, t("common.something_went_wrong_please_try_again"))}</p>
        <Button variant="secondary" size="sm" onClick={() => stats.refetch()}>
          {t("common.try_again")}
        </Button>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3" aria-busy="true">
      <StatCard label={t("workspace.surveys.distributions.opens")} value="" isLoading />
      <StatCard label={t("common.responses")} value="" isLoading />
      <StatCard label={t("workspace.surveys.distributions.completion_rate")} value="" isLoading />
    </div>
  );
};

/** The completion rate chart's tooltip: the day and its rate, a dash on a day without opens. */
const CompletionRateTooltip = ({
  active,
  payload,
  label,
  locale,
}: Readonly<{ active?: boolean; payload?: { value?: unknown }[]; label?: string; locale: string }>) => {
  const { t } = useTranslation();
  if (!active || !payload?.length) return null;
  const value = payload[0].value;
  return (
    <div className="border-border/50 grid min-w-32 gap-1.5 rounded-lg border bg-white px-2.5 py-1.5 text-xs shadow-xl">
      <p className="font-medium">{label}</p>
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">{t("workspace.surveys.distributions.completion_rate")}</span>
        <span className="text-foreground font-mono font-medium tabular-nums">
          {formatStatsRate(typeof value === "number" ? value : null, locale)}
        </span>
      </div>
    </div>
  );
};

const DistributionStatsContent = ({
  stats,
  isUpdating,
}: Readonly<{ stats: TDistributionRangeStatsResponse; isUpdating: boolean }>) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const { totals } = stats;
  const hasCounts = totals.opens > 0 || totals.responses > 0;
  const showsRateChart = totals.opens >= RATE_CHART_MIN_OPENS;
  const rows = stats.days.map((day) => ({ ...day, label: formatStatsDay(day.date, locale) }));

  const countsConfig: ChartConfig = {
    opens: { label: t("workspace.surveys.distributions.opens"), color: "var(--color-slate-300)" },
    responses: { label: t("common.responses"), color: "var(--color-slate-800)" },
  };
  const rateConfig: ChartConfig = {
    completionRate: {
      label: t("workspace.surveys.distributions.completion_rate"),
      color: "var(--color-slate-800)",
    },
  };
  const xAxis = (
    <XAxis
      dataKey="label"
      tickLine={false}
      axisLine={false}
      tickMargin={8}
      minTickGap={16}
      interval="equidistantPreserveStart"
    />
  );

  return (
    // A new range keeps the last numbers on screen, dimmed, until its own arrive.
    <div aria-busy={isUpdating} className={cn("space-y-4 transition-opacity", isUpdating && "opacity-60")}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          label={t("workspace.surveys.distributions.opens")}
          value={formatStatsCount(totals.opens, locale)}
          tooltipText={t("workspace.surveys.distributions.stats.opens_tooltip")}
        />
        <StatCard
          label={t("common.responses")}
          value={formatStatsCount(totals.responses, locale)}
          tooltipText={t("workspace.surveys.distributions.stats.responses_tooltip")}
        />
        <StatCard
          label={t("workspace.surveys.distributions.completion_rate")}
          value={formatStatsRate(totals.completionRate, locale)}
          tooltipText={t("workspace.surveys.distributions.stats.completion_rate_tooltip")}
        />
      </div>

      {hasCounts ? (
        <div className={cn("grid grid-cols-1 gap-4", showsRateChart && "lg:grid-cols-2")}>
          <section className={SECTION}>
            <h2 className="mb-4 text-sm font-semibold text-slate-900">
              {t("workspace.surveys.distributions.stats.opens_and_responses")}
            </h2>
            <ChartContainer config={countsConfig} className="h-64 w-full">
              <BarChart data={rows} barGap={2}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                {xAxis}
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={44}
                  allowDecimals={false}
                  tickFormatter={(value: number) => formatStatsCount(value, locale)}
                />
                <ChartTooltip cursor={{ fill: "var(--color-slate-100)" }} content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar dataKey="opens" fill="var(--color-opens)" radius={[4, 4, 0, 0]} />
                <Bar dataKey="responses" fill="var(--color-responses)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ChartContainer>
          </section>
          {showsRateChart && (
            <section className={SECTION}>
              <h2 className="mb-4 text-sm font-semibold text-slate-900">
                {t("workspace.surveys.distributions.completion_rate")}
              </h2>
              <ChartContainer config={rateConfig} className="h-64 w-full">
                <LineChart data={rows}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  {xAxis}
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    width={44}
                    tickFormatter={(value: number) => formatStatsRate(value, locale)}
                  />
                  <ChartTooltip content={<CompletionRateTooltip locale={locale} />} />
                  {/* A day without opens has no rate: the line breaks there instead of dropping to 0. Dots show
                    a day that stands alone between such gaps. */}
                  <Line
                    dataKey="completionRate"
                    type="monotone"
                    stroke="var(--color-completionRate)"
                    strokeWidth={2}
                    dot={{ r: 3, fill: "var(--color-completionRate)" }}
                    connectNulls={false}
                    // Recharts draws the dots only once the line's animation ends, which a lone point never does.
                    isAnimationActive={false}
                  />
                </LineChart>
              </ChartContainer>
            </section>
          )}
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <ChartColumnIcon className="size-6 text-slate-400" strokeWidth={1.5} />
          <p className="text-sm font-medium text-slate-700">
            {t("workspace.surveys.distributions.stats.no_data_title")}
          </p>
          <p className="max-w-sm text-sm text-slate-500">
            {t("workspace.surveys.distributions.stats.no_data_description")}
          </p>
        </div>
      )}

      {stats.networks && <NetworkTable networks={stats.networks} locale={locale} />}
    </div>
  );
};

/** A Social post's opens and responses per network, the untagged ones last. */
const NetworkTable = ({
  networks,
  locale,
}: Readonly<{ networks: TDistributionNetworkStats[]; locale: string }>) => {
  const { t } = useTranslation();
  return (
    <section className={SECTION}>
      <h2 className="text-sm font-semibold text-slate-900">
        {t("workspace.surveys.distributions.stats.by_network")}
      </h2>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("workspace.surveys.distributions.stats.network")}</TableHead>
            <TableHead className="text-right">{t("workspace.surveys.distributions.opens")}</TableHead>
            <TableHead className="text-right">{t("common.responses")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {networks.map(({ network, opens, responses }) => (
            <TableRow key={network ?? "untagged"}>
              <TableCell className={network ? "font-medium text-slate-800" : "text-slate-500 italic"}>
                {network
                  ? SOCIAL_NETWORK_BRANDS[network].name
                  : t("workspace.surveys.distributions.stats.untagged")}
              </TableCell>
              <TableCell className="text-right text-slate-600 tabular-nums">
                {formatStatsCount(opens, locale)}
              </TableCell>
              <TableCell className="text-right text-slate-600 tabular-nums">
                {formatStatsCount(responses, locale)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="mt-3 text-xs text-slate-500">
        {t("workspace.surveys.distributions.stats.untagged_hint")}
      </p>
    </section>
  );
};
