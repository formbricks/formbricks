"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TopicAutomationZodType } from "@formbricks/api-v3-schemas";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { Label } from "@/modules/ui/components/label";
import { Switch } from "@/modules/ui/components/switch";
import { topicKeys, useWeeklyTopics } from "../hooks/use-topics";
import { type TTopicScope, readTopicAutomation, setTopicAutomation } from "../lib/topics-api-client";

export const TopicPolicyPanel = ({
  scope,
  canCompute,
  canWrite,
  hasTree,
  onSelect,
}: Readonly<{
  scope: TTopicScope;
  canCompute: boolean;
  canWrite: boolean;
  hasTree: boolean;
  onSelect: (id: string) => void;
}>) => {
  const { t } = useTranslation();
  const client = useQueryClient();
  const automation = useQuery({
    queryKey: topicKeys.automation(scope),
    queryFn: ({ signal }) => readTopicAutomation(scope, signal),
  });
  const weekly = useWeeklyTopics(scope, hasTree);
  const mutation = useMutation({
    mutationFn: (enabled: boolean) => {
      const observed = client.getQueryData<TopicAutomationZodType>(topicKeys.automation(scope));
      if (!observed) throw new Error("Read the automation policy before changing it");
      return setTopicAutomation(scope, enabled, observed.updatedAt);
    },
    onSuccess: (data) => client.setQueryData(topicKeys.automation(scope), data),
    onSettled: () => client.invalidateQueries({ queryKey: topicKeys.automation(scope) }),
  });
  const added = weekly.data?.pages.flatMap((page) => page.topics) ?? [];
  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="topic-automation">{t("workspace.unify.topic_management.automation")}</Label>
          <p className="text-xs text-slate-500">
            {t("workspace.unify.topic_management.automation_description")}
          </p>
        </div>
        <Switch
          id="topic-automation"
          checked={automation.data?.enabled ?? false}
          disabled={
            !canWrite ||
            (!canCompute && !automation.data?.enabled) ||
            !automation.isSuccess ||
            mutation.isPending
          }
          onCheckedChange={(enabled) => mutation.mutate(enabled)}
        />
      </div>
      {(automation.isError || mutation.isError) && (
        <Alert variant="error" size="small">
          <AlertDescription>{t("workspace.unify.topic_management.automation_failed")}</AlertDescription>
          <Button variant="secondary" size="sm" onClick={() => void automation.refetch()}>
            {t("common.retry")}
          </Button>
        </Alert>
      )}
      {added.length > 0 && (
        <div className="space-y-2 border-t border-slate-100 pt-3">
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
