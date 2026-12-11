"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { SearchBar } from "@/modules/ui/components/search-bar";
import { FeedbackRecordCard } from "../../components/feedback-record-card";
import { taxonomyKeys } from "../lib/query";
import { type TTopicScope, searchTopicComments } from "../lib/topics-api-client";

export const TopicCommentExplorer = ({ scope }: Readonly<{ scope: TTopicScope }>) => {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState("");
  const query = useInfiniteQuery({
    queryKey: [...taxonomyKeys.all, "comment-explorer", scope, submitted],
    enabled: Boolean(submitted),
    queryFn: ({ signal, pageParam }) => searchTopicComments(scope, submitted, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.meta.nextCursor ?? undefined,
  });
  const matches = query.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <section className="max-w-4xl space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold">{t("workspace.unify.topic_management.comment_explorer")}</h2>
      <p className="text-xs text-slate-500">
        {t("workspace.unify.topic_management.comment_explorer_description")}
      </p>
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) setSubmitted(text.trim());
        }}>
        <SearchBar
          value={text}
          onChange={setText}
          placeholder={t("workspace.unify.topic_management.comment_query")}
          className="flex-1"
        />
        <Button type="submit" variant="secondary" disabled={!text.trim()} loading={query.isFetching}>
          {t("common.search")}
        </Button>
      </form>
      {query.isError && (
        <Alert variant="warning" size="small">
          <AlertDescription>{t("workspace.unify.topic_management.comment_search_failed")}</AlertDescription>
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </Alert>
      )}
      {query.isSuccess && matches.length === 0 && (
        <p className="text-sm text-slate-500">{t("workspace.unify.topic_management.no_comments")}</p>
      )}
      {matches.length > 0 && (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">{t("workspace.unify.topic_management.comment_sample")}</p>
          {matches.map((match) => {
            const strength = t("workspace.unify.topic_management.match_strength", {
              score: Math.round(match.score * 100),
            });
            // The same card as the Topics page; the bare match only if its record could not be read.
            return match.record ? (
              <FeedbackRecordCard
                key={match.feedback_record_id}
                record={match.record}
                workspaceId={scope.workspaceId}
                datasetId={scope.datasetId}
                leadingMeta={<span className="font-medium text-slate-600">{strength}</span>}
              />
            ) : (
              <article key={match.feedback_record_id} className="rounded-md border border-slate-200 p-3">
                <h3 className="text-xs font-semibold text-slate-500">{match.field_label}</h3>
                <p className="mt-1 text-sm break-words whitespace-pre-wrap">{match.value_text}</p>
                <p className="mt-2 text-xs text-slate-500">{strength}</p>
              </article>
            );
          })}
          {query.hasNextPage && (
            <Button
              variant="secondary"
              size="sm"
              loading={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}>
              {t("workspace.unify.topic_management.more_comments")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
};
