"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { topicKeys } from "../../hooks/use-topics";
import { topicAssignmentLabels } from "../../lib/topic-copy";
import { type TTopicScope, readRecordTopics } from "../../lib/topics-api-client";

/** Load plural assignments only for the answer the reader expands, never every visible card. */
export const RecordTopicAssignments = ({
  scope,
  recordId,
}: Readonly<{ scope: TTopicScope; recordId: string }>) => {
  const { t } = useTranslation();
  const labels = topicAssignmentLabels(t);
  const [expanded, setExpanded] = useState(false);
  const query = useQuery({
    queryKey: topicKeys.assignments(scope, recordId),
    enabled: expanded,
    queryFn: ({ signal }) => readRecordTopics(scope, recordId, signal),
    staleTime: 5000,
  });
  return (
    <div className="mt-3 border-t border-slate-100 pt-2">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}>
        {t("workspace.unify.topic_management.answer_topics")}
      </Button>
      {expanded && (
        <div className="space-y-2 p-2 text-xs text-slate-600">
          {query.isLoading && <p>{t("common.loading")}</p>}
          {query.isError && (
            <>
              <p>{t("workspace.unify.topic_management.assignments_failed")}</p>
              <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
                {t("common.retry")}
              </Button>
            </>
          )}
          {query.data && (
            <>
              <p>{labels[query.data.status]}</p>
              <ul className="space-y-2">
                {query.data.assignments.map((assignment) => (
                  <li key={assignment.topic_id} className="break-words">
                    <span>{assignment.path.map((node) => node.label).join(" / ")}</span>
                    <span className="ml-2 text-slate-400">
                      {assignment.provenance === "legacy"
                        ? t("workspace.unify.topic_management.legacy_assignment")
                        : t("workspace.unify.topic_management.verified_assignment")}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
};
