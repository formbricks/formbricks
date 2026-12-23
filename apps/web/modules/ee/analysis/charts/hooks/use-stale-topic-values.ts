"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
  findStaleTopicValues,
  topicValueSearch,
  topicValuesToVerify,
} from "@/modules/ee/analysis/charts/lib/topic-fields";
import { chartFieldValuesQuery } from "./chart-field-values-query";

/**
 * The picked values of a topic field the current taxonomy no longer has (`findStaleTopicValues`), read
 * against the field's first page of values and, for a long taxonomy whose first page does not reach a
 * picked value, a search for each such value. Empty for any other field.
 *
 * Opening the value picker reads the first page again, as it shares its query: the searches are read again
 * with it, so a topic renamed meanwhile is flagged even when it lies beyond that page.
 */
export const useStaleTopicValues = ({
  workspaceId,
  datasetId,
  field,
  picked,
  enabled,
}: {
  workspaceId: string;
  datasetId: string;
  field: string;
  picked: readonly string[];
  enabled: boolean;
}): string[] => {
  const { data: currentValues, dataUpdatedAt: currentReadAt } = useQuery(
    chartFieldValuesQuery({ workspaceId, datasetId, field, enabled })
  );
  const current = currentValues?.map((item) => item.value);
  const toVerify = enabled ? topicValuesToVerify(picked, current) : [];
  const verifications = useQueries({
    queries: toVerify.map((value) =>
      chartFieldValuesQuery({ workspaceId, datasetId, field, search: topicValueSearch(value) })
    ),
  });

  const lastCurrentReadAt = useRef(currentReadAt);
  useEffect(() => {
    if (lastCurrentReadAt.current === currentReadAt) return;
    const wasRead = lastCurrentReadAt.current > 0;
    lastCurrentReadAt.current = currentReadAt;
    if (wasRead) for (const verification of verifications) void verification.refetch();
  }, [currentReadAt, verifications]);

  if (!enabled) return [];
  const verifiedByValue = new Map(
    toVerify.flatMap((value, index) => {
      const found = verifications[index]?.data?.map((item) => item.value);
      return found ? [[value, found] as const] : [];
    })
  );
  return findStaleTopicValues(picked, current, verifiedByValue);
};
