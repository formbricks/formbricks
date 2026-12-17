"use client";

import { useTranslation } from "react-i18next";
import type { TTopicPairingHint } from "@/modules/ee/analysis/charts/lib/topic-fields";
import {
  getTranslatedFieldLabel,
  isResponseTopicDimensionId,
} from "@/modules/ee/analysis/lib/schema-definition";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";

/**
 * Tells the author that a topic field and the chart's measures do not go together and which field does.
 * One notice per field, in the wording of the direction: scores need the response's topic, counts and
 * sentiment the record's own. A hint, never a rewrite: the chart is not regrouped under anyone.
 */
export function TopicPairingHints({ hints }: Readonly<{ hints: readonly TTopicPairingHint[] }>) {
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
            <AlertDescription>
              {isResponseTopicDimensionId(from)
                ? t("workspace.analysis.charts.topic_hint_use_record_field", params)
                : t("workspace.analysis.charts.topic_hint_use_response_field", params)}
            </AlertDescription>
          </Alert>
        );
      })}
    </>
  );
}
