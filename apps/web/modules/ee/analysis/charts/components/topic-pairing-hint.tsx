"use client";

import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { TTopicPairingHint } from "@/modules/ee/analysis/charts/lib/topic-fields";
import { getTranslatedFieldLabel } from "@/modules/ee/analysis/lib/schema-definition";
import { isResponseTopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";

const getHintText = (
  from: string,
  forFilters: boolean,
  params: { field: string; suggestion: string },
  t: TFunction
): string => {
  if (isResponseTopicDimensionId(from)) {
    return forFilters
      ? t("workspace.analysis.charts.topic_hint_filter_use_record_field", params)
      : t("workspace.analysis.charts.topic_hint_use_record_field", params);
  }
  return forFilters
    ? t("workspace.analysis.charts.topic_hint_filter_use_response_field", params)
    : t("workspace.analysis.charts.topic_hint_use_response_field", params);
};

/**
 * Tells the author that a topic field and the chart's measures do not go together and which field does.
 * One notice per field, in the wording of the direction: scores need the response's topic, counts and
 * sentiment the record's own. A hint, never a rewrite: the chart is not regrouped under anyone.
 */
export function TopicPairingHints({
  hints,
  context,
}: Readonly<{
  hints: readonly TTopicPairingHint[];
  /** Where the hint shows: it tells the author to group by the other field, or to filter by it. */
  context: "grouping" | "filters";
}>) {
  const { t } = useTranslation();
  return (
    <>
      {hints.map(({ from, to }) => {
        const params = {
          field: getTranslatedFieldLabel(from, t),
          suggestion: getTranslatedFieldLabel(to, t),
        };
        return (
          <Alert key={from} variant="warning" alertRole="status">
            <AlertDescription>{getHintText(from, context === "filters", params, t)}</AlertDescription>
          </Alert>
        );
      })}
    </>
  );
}
