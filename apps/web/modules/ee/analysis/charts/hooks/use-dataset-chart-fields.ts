"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { TV3ChartFieldCatalog } from "@/app/api/v3/charts/lib/resources";
import { toBuilderAnswerQuestions } from "@/modules/ee/analysis/charts/lib/catalog-answer-questions";
import { mergeEmbeddedFields } from "@/modules/ee/analysis/charts/lib/catalog-embedded-fields";
import type { TTopicFilterField } from "@/modules/ee/analysis/charts/lib/filter-conditions";
import { toTopicFilterFields } from "@/modules/ee/analysis/charts/lib/topic-fields";
import type { TAnswerQuestion } from "@/modules/ee/analysis/lib/answer-filter";
import type { TEmbeddedChartField } from "@/modules/ee/analysis/lib/field-catalog";
import type { TDatasetQuestion } from "@/modules/ee/analysis/lib/question-filter";
import type { TResponseTableQuestion } from "@/modules/ee/analysis/lib/response-table/query";
import { type TDatasetFieldsStatus, chartFieldCatalogQuery } from "./chart-field-catalog-query";

export type TDatasetBuilderFields = TDatasetFieldsStatus & {
  /** The dataset's embedded-data keys, each with the member it compiles to. */
  embeddedFields: TEmbeddedChartField[];
  /** The questions an answer filter may name. */
  answerQuestions: TAnswerQuestion[];
  /** The questions a question filter (`FeedbackRecords.fieldId`) may name, picked by label (ENG-7323). */
  questions: TDatasetQuestion[];
  /** The questions an answer column of a Response table may show (ENG-8567). */
  responseTableQuestions: TResponseTableQuestion[];
  /** The topic fields, listed only for a dataset with an active taxonomy the organization may read (ENG-6990). */
  topicFields: TTopicFilterField[];
  /** Why `topicFields` is empty, when it is: no taxonomy yet, or its topics could not be loaded. Unknown until loaded. */
  topicsStatus?: TV3ChartFieldCatalog["topicsStatus"];
};

/**
 * What one Feedback Dataset adds to the chart builder's fields: its embedded-data keys and its answerable
 * questions, both read off the dataset's public field catalog (`GET /api/v3/charts/fields`) — the same
 * read an API or MCP caller makes. Empty until loaded, or without a dataset; `isLoading` and `error` let
 * the builder hold back rules that name them until they can be shown by name.
 */
export const useDatasetChartFields = (
  workspaceId: string,
  feedbackDirectoryId: string | null | undefined
): TDatasetBuilderFields => {
  const catalog = useQuery(chartFieldCatalogQuery(workspaceId, feedbackDirectoryId ?? ""));

  const embeddedFields = useMemo(() => mergeEmbeddedFields([catalog.data?.fields ?? []]), [catalog.data]);
  const answerQuestions = useMemo(
    () => toBuilderAnswerQuestions(catalog.data?.answerQuestions),
    [catalog.data]
  );
  const questions = useMemo(() => catalog.data?.questions ?? [], [catalog.data]);
  const responseTableQuestions = useMemo(() => catalog.data?.responseTableQuestions ?? [], [catalog.data]);
  const topicFields = useMemo(() => toTopicFilterFields(catalog.data?.fields), [catalog.data]);
  const { refetch } = catalog;

  return {
    embeddedFields,
    answerQuestions,
    questions,
    responseTableQuestions,
    topicFields,
    topicsStatus: catalog.data?.topicsStatus,
    isLoading: catalog.isLoading,
    error: catalog.error,
    retry: () => {
      void refetch();
    },
  };
};
