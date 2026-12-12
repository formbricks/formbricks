"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TopicTreeZodType } from "@formbricks/api-v3-schemas";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { AiIcon } from "@/modules/ui/components/ai";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { useTopicDraft } from "../hooks/use-topics";
import { TopicDraftAttempts } from "../lib/draft-attempts";
import { MIN_OPEN_TEXT_RECORDS } from "../lib/gate";
import { taxonomyKeys } from "../lib/query";
import {
  type TTopicScope,
  createTopicDraft,
  decideTopicDraft,
  resumeTopicDraft,
} from "../lib/topics-api-client";
import { TopicJobPanel } from "./topic-job-panel";
import { TopicTreePanel } from "./topic-tree-panel";

export const TopicDraftDialog = ({
  scope,
  tree,
  canBuild,
  canCompute,
  onClose,
}: Readonly<{
  scope: TTopicScope;
  tree: TopicTreeZodType;
  canBuild: boolean;
  canCompute: boolean;
  onClose: () => void;
}>) => {
  const { t } = useTranslation();
  const client = useQueryClient();
  const query = useTopicDraft(scope, true);
  const review = query.data;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const attempts = useRef(new TopicDraftAttempts());
  const receipt = (key: string) => attempts.current.receipt(key);
  const mutation = useMutation({
    mutationFn: async (action: "create" | "apply" | "discard" | "resume" | "rebuild") => {
      if (action === "create" || action === "rebuild") {
        if (action === "rebuild" && review)
          await decideTopicDraft(scope, review.draft.id, "discard", receipt(`discard:${review.draft.id}`));
        return createTopicDraft({
          ...scope,
          treeId: tree.tree_id,
          expectedRevision: tree.revision,
          mutationId: receipt(`create:${tree.tree_id}:${tree.revision}:${review?.draft.id ?? "new"}`),
        });
      }
      if (!review) throw new Error("No current draft");
      if (action === "resume")
        return resumeTopicDraft(
          scope,
          review,
          receipt(`resume:${review.job.id}:${review.job.budget.resume_count}`)
        );
      return decideTopicDraft(scope, review.draft.id, action, attempts.current.decision(action, review));
    },
    onSuccess: async (_data, action) => {
      await client.invalidateQueries({ queryKey: taxonomyKeys.all });
      if (action === "discard") onClose();
    },
    onError: () => client.invalidateQueries({ queryKey: taxonomyKeys.all }),
  });
  const conflict = mutation.error instanceof V3ApiError && mutation.error.status === 409;
  const noDraft = !review || review.draft.state === "discarded" || review.draft.state === "applied";
  const needsRebuild = Boolean(
    review?.requires_rebuild || review?.draft.state === "stale" || review?.draft.state === "failed"
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}>
      {/* Narrow to start; wide once there is a draft tree to review. */}
      <DialogContent width={noDraft ? "narrow" : "wide"} disableCloseOnOutsideClick={mutation.isPending}>
        <DialogHeader>
          <DialogTitle>{t("workspace.unify.topic_management.start_over_title")}</DialogTitle>
          <DialogDescription>
            {t("workspace.unify.topic_management.start_over_description")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {noDraft ? (
            // Before building: when to choose this over Refresh, then what Apply does, as a warning
            // because it can't be undone.
            <div className="space-y-3">
              <p className="text-sm text-slate-700">
                {t("workspace.unify.topic_management.start_over_when")}
              </p>
              <Alert variant="info">
                <AlertDescription>{t("workspace.unify.topic_management.start_over_apply")}</AlertDescription>
              </Alert>
              <Alert variant="warning">
                <AlertDescription>
                  {t("workspace.unify.topic_management.start_over_irreversible")}
                </AlertDescription>
              </Alert>
            </div>
          ) : (
            <div className="space-y-3">
              <Alert variant="info">
                <AlertDescription>{t("workspace.unify.topic_management.start_over_review")}</AlertDescription>
              </Alert>
              <Alert variant="warning">
                <AlertDescription>
                  {t("workspace.unify.topic_management.start_over_irreversible")}
                </AlertDescription>
              </Alert>
            </div>
          )}
          {!canBuild && (
            <Alert variant="warning" size="small">
              <AlertDescription>
                {t("workspace.unify.topic_management.draft_minimum", { min: MIN_OPEN_TEXT_RECORDS })}
              </AlertDescription>
            </Alert>
          )}
          {query.isError && (
            <Alert variant="error" size="small">
              <AlertDescription>{t("workspace.unify.topic_management.draft_read_failed")}</AlertDescription>
              <Button variant="secondary" onClick={() => void query.refetch()}>
                {t("common.retry")}
              </Button>
            </Alert>
          )}
          {query.isLoading && <p>{t("common.loading")}</p>}
          {mutation.isError && (
            <Alert variant="error" size="small">
              <AlertDescription>
                {conflict
                  ? t("workspace.unify.topic_management.draft_conflict")
                  : t("workspace.unify.topic_management.save_failed")}
              </AlertDescription>
            </Alert>
          )}
          {!noDraft && review && (
            <>
              {/* The same card as Refresh: status, progress, what went wrong and the one way out. */}
              <TopicJobPanel
                job={review.job}
                canResume={canCompute && !needsRebuild}
                isResuming={mutation.isPending && mutation.variables === "resume"}
                onResume={() => mutation.mutate("resume")}
                needsRebuild={Boolean(review.requires_rebuild)}
                canRebuild={canCompute && canBuild && !mutation.isPending}
                isRebuilding={mutation.isPending && mutation.variables === "rebuild"}
                onRebuild={() => mutation.mutate("rebuild")}
              />
              {review.draft.state === "applying" && (
                <p className="text-sm text-slate-600">
                  {t("workspace.unify.topic_management.draft_applying")}
                </p>
              )}
              {!needsRebuild && review.tree && (
                <TopicTreePanel
                  tree={review.tree}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  canWrite={false}
                  preview
                />
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
            {t("common.close")}
          </Button>
          {!query.isError &&
            !query.isLoading &&
            (noDraft ? (
              <Button
                variant="ai-primary"
                disabled={!canCompute || !canBuild}
                loading={mutation.isPending}
                onClick={() => mutation.mutate("create")}>
                <AiIcon tone="ai-light" />
                {t("workspace.unify.topic_management.build_draft")}
              </Button>
            ) : (
              <>
                <Button
                  variant="secondary"
                  disabled={mutation.isPending}
                  onClick={() => mutation.mutate("discard")}>
                  {/* While applying, Discard also stops the sorting; the live taxonomy stays as it is. */}
                  {review?.draft.state === "applying"
                    ? t("workspace.unify.topic_management.cancel_and_discard")
                    : t("workspace.unify.topic_management.discard")}
                </Button>
                {!needsRebuild && (
                  <Button
                    disabled={
                      !canCompute || mutation.isPending || review?.draft.state !== "ready" || !review.tree
                    }
                    loading={mutation.isPending && mutation.variables === "apply"}
                    onClick={() => mutation.mutate("apply")}>
                    {t("workspace.unify.topic_management.apply")}
                  </Button>
                )}
              </>
            ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
