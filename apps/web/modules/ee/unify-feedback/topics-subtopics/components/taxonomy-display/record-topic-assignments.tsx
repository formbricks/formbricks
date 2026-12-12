"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { InfoTooltipContent } from "@/modules/ui/components/info-tooltip";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";
import { Tooltip, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";
import { topicKeys } from "../../hooks/use-topics";
import { topicAssignmentLabels } from "../../lib/topic-copy";
import { type TTopicScope, readRecordTopics } from "../../lib/topics-api-client";

/**
 * "All topics" in a record's meta row. Loads the answer's plural assignments only when the reader
 * hovers it, never for every visible card.
 */
export const RecordTopicAssignments = ({
  scope,
  recordId,
}: Readonly<{ scope: TTopicScope; recordId: string }>) => {
  const { t } = useTranslation();
  const labels = topicAssignmentLabels(t);
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: topicKeys.assignments(scope, recordId),
    enabled: open,
    queryFn: ({ signal }) => readRecordTopics(scope, recordId, signal),
    staleTime: 5000,
  });
  const assignments = query.data?.assignments ?? [];

  return (
    // Opens at once on hover, in the dark info tooltip used for explanations across the app.
    <TooltipProvider delayDuration={0}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="link"
            className="h-auto cursor-default rounded-sm p-0 text-xs text-slate-600 underline decoration-slate-300 decoration-dotted underline-offset-2 hover:text-slate-900 hover:decoration-slate-500">
            {t("workspace.unify.topic_management.all_topics")}
          </Button>
        </TooltipTrigger>
        {/* Wide enough that a topic path reads on one line, so "/" reads as the separator. */}
        <InfoTooltipContent className="max-w-[480px]">
          <div className="space-y-1.5 text-left">
            <p className="font-semibold">{t("workspace.unify.topic_management.all_topic_assignments")}</p>
            {query.isLoading && <LoadingSpinner className="m-0 size-4 text-white" />}
            {query.isError && <p>{t("workspace.unify.topic_management.assignments_failed")}</p>}
            {query.data && assignments.length === 0 && <p>{labels[query.data.status]}</p>}
            {assignments.length > 0 && (
              <ul className="space-y-1">
                {assignments.map((assignment) => (
                  <li key={assignment.topic_id}>
                    {assignment.path.map((node) => node.label).join(" / ")}
                    {assignment.provenance === "legacy" && (
                      <span className="ml-1.5 opacity-70">
                        {t("workspace.unify.topic_management.legacy_assignment")}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </InfoTooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};
