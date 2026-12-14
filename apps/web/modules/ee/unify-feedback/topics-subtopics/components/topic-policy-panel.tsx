"use client";

import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { useWeeklyTopics } from "../hooks/use-topics";
import type { TTopicScope } from "../lib/topics-api-client";

/** Topics added by weekly automation. The automation switch itself lives in the dataset's settings. */
export const TopicPolicyPanel = ({
  scope,
  hasTree,
  onSelect,
}: Readonly<{
  scope: TTopicScope;
  hasTree: boolean;
  onSelect: (id: string) => void;
}>) => {
  const { t } = useTranslation();
  const weekly = useWeeklyTopics(scope, hasTree);
  const added = weekly.data?.pages.flatMap((page) => page.topics) ?? [];
  if (added.length === 0 && !weekly.isError) return null;
  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      {added.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-sm font-medium">{t("workspace.unify.topic_management.weekly_additions")}</h2>
          <div className="flex flex-wrap gap-2">
            {added.map((topic) => (
              <Button
                key={topic.id}
                variant="secondary"
                size="sm"
                className="h-auto max-w-full whitespace-normal"
                onClick={() => onSelect(topic.id)}>
                {topic.label}
              </Button>
            ))}
          </div>
          {weekly.hasNextPage && (
            <Button
              variant="ghost"
              size="sm"
              loading={weekly.isFetchingNextPage}
              onClick={() => void weekly.fetchNextPage()}>
              {t("workspace.unify.topic_management.more_additions")}
            </Button>
          )}
        </div>
      )}
      {weekly.isError && (
        <Alert variant="warning" size="small">
          <AlertDescription>{t("workspace.unify.topic_management.weekly_failed")}</AlertDescription>
          <Button variant="secondary" size="sm" onClick={() => void weekly.refetch()}>
            {t("common.retry")}
          </Button>
        </Alert>
      )}
    </section>
  );
};
