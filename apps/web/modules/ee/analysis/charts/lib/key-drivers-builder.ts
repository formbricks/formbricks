import type { TChartQuery } from "@formbricks/types/analysis";
import {
  DEFAULT_KEY_DRIVERS_QUERY,
  DRIVER_DIMENSION_IDS,
  DRIVER_SCORE_IDS,
  type TKeyDriversQuery,
} from "@/modules/ee/analysis/lib/key-drivers/query";
import {
  type ChartBuilderState,
  buildCubeQuery,
  hasIncompleteFilterRow,
  parseQueryToState,
} from "@/modules/ee/analysis/lib/query-builder";
import {
  RESPONSE_SUBTOPIC_DIMENSION_ID,
  RESPONSE_TOPIC_DIMENSION_ID,
  isSubtopicDimensionId,
  isTopicDimensionId,
} from "@/modules/ee/analysis/lib/topic-field-definitions";

/** The builder form of a Key drivers chart (ENG-8565): its score and topic field, its filters and date range. */
export type TKeyDriversBuilderState = TKeyDriversQuery &
  Pick<ChartBuilderState, "filters" | "filterLogic" | "timeDimension">;

/**
 * The form for a query, whatever chart it was made for: the first score and topic field in it that Key drivers
 * can show, and its defaults for what it lacks. A record-level topic field reads as the response's.
 */
export const parseKeyDriversState = (
  query: TChartQuery = DEFAULT_KEY_DRIVERS_QUERY
): TKeyDriversBuilderState => {
  const { filters = [], filterLogic = "and", timeDimension = null } = parseQueryToState(query);
  const topicField = query.dimensions?.find(isTopicDimensionId);
  return {
    score: query.measures?.find((id) => DRIVER_SCORE_IDS.includes(id)) ?? DRIVER_SCORE_IDS[0],
    dimension:
      topicField && isSubtopicDimensionId(topicField)
        ? RESPONSE_SUBTOPIC_DIMENSION_ID
        : RESPONSE_TOPIC_DIMENSION_ID,
    filters,
    filterLogic,
    timeDimension,
  };
};

export const buildKeyDriversQuery = ({
  score,
  dimension,
  timeDimension,
  ...narrowing
}: TKeyDriversBuilderState): TChartQuery => {
  const { filters, timeDimensions } = buildCubeQuery({
    ...narrowing,
    timeDimension: timeDimension && {
      dimension: timeDimension.dimension,
      dateRange: timeDimension.dateRange,
    },
    selectedMeasures: [],
    selectedDimensions: [],
  });
  return {
    measures: [score],
    dimensions: [dimension],
    ...(filters ? { filters } : {}),
    ...(timeDimensions ? { timeDimensions } : {}),
  };
};

/** A query as the form holds it, serialised so two forms that run the same query compare equal. */
export const toKeyDriversQueryJson = (query: TChartQuery | undefined): string =>
  JSON.stringify(buildKeyDriversQuery(parseKeyDriversState(query)));

export const isKeyDriversStateComplete = ({ dimension, filters }: TKeyDriversBuilderState): boolean =>
  DRIVER_DIMENSION_IDS.includes(dimension) && !hasIncompleteFilterRow(filters);
