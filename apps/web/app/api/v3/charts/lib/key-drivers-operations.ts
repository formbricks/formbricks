import "server-only";
import type { TChartConfig } from "@formbricks/types/analysis";
import type {
  TDashboardFilter,
  TDashboardFilterPicks,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { computeKeyDrivers } from "@/modules/ee/analysis/lib/key-drivers/impact";
import {
  DEFAULT_MINIMUM_ANSWERS,
  DRIVER_SCORES,
  readKeyDriversQuery,
} from "@/modules/ee/analysis/lib/key-drivers/query";
import { findPickedTopics } from "@/modules/ee/analysis/lib/key-drivers/topic-picks";
import { runChartQuery } from "@/modules/ee/analysis/lib/run-chart-query";
import type { TV3ChartData, TV3KeyDrivers } from "./resources";

/** The caller's own Topic filters, which a Key drivers chart leaves out and highlights instead (ADR-0026). */
export type TIgnoredTopicFilters = { filters: readonly TDashboardFilter[]; picks: TDashboardFilterPicks };

const NO_TOPIC_FILTERS: TIgnoredTopicFilters = { filters: [], picks: {} };

/**
 * A Key drivers chart (ENG-8565): two Cube queries, the answers of every response and those of each Topic,
 * under the same filters, date range and access. Null for a query the validator let through that is no Key
 * drivers query, which it does not.
 */
export const readKeyDrivers = async (
  run: Parameters<typeof runChartQuery>[0],
  config: TChartConfig | undefined,
  ignored: TIgnoredTopicFilters = NO_TOPIC_FILTERS
): Promise<Pick<TV3ChartData, "rows"> & { keyDrivers: TV3KeyDrivers }> => {
  const query = readKeyDriversQuery(run.query);
  if (!query) throw new Error("Not a Key drivers query");
  const { answers, positive, negative } = DRIVER_SCORES[query.score];
  const { filters, timeDimensions } = run.query;
  const counts = {
    measures: [answers, positive, ...(negative ? [negative] : [])],
    ...(filters ? { filters } : {}),
    ...(timeDimensions ? { timeDimensions } : {}),
  };
  const totals = await runChartQuery({ ...run, query: counts });
  const byTopic = await runChartQuery({ ...run, query: { ...counts, dimensions: [query.dimension] } });

  const minimumAnswers = config?.minimumAnswers ?? DEFAULT_MINIMUM_ANSWERS;
  const result = computeKeyDrivers({
    query,
    totals: totals.rows[0],
    byTopic: byTopic.rows,
    minimumAnswers,
  });
  return {
    rows: result.rows,
    keyDrivers: {
      minimumAnswers,
      score: result.score,
      answers: result.answers,
      mentionedByAll: result.mentionedByAll,
      ignoredFilters: ignored.filters.map(({ id, label }) => ({ id, label })),
      pickedTopics: findPickedTopics(
        result.rows.map((row) => String(row[query.dimension])),
        query.dimension,
        ignored.filters,
        ignored.picks
      ),
    },
  };
};
