"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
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
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import {
  type TKnowledgeGraphGroup,
  type TKnowledgeGraphGroupTarget,
  type TKnowledgeGraphSummary,
  knowledgeGraphKeys,
  previewKnowledgeGraphAssignment,
  reassignKnowledgeGraphRequest,
} from "../lib/api-client";
import { KnowledgeGraphAffectedReferences } from "./affected-references";
import { KnowledgeGraphAssignmentTargetPicker } from "./assignment-target-picker";

export const KnowledgeGraphAssignmentDialog = ({
  organizationId,
  graphs,
  onClose,
}: Readonly<{
  organizationId: string;
  graphs: TKnowledgeGraphSummary[];
  onClose: () => void;
}>) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const [review, setReview] = useState<{
    target: TKnowledgeGraphGroupTarget;
    group: TKnowledgeGraphGroup;
  } | null>(null);
  const [destinationId, setDestinationId] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      if (!review || !destinationId) return;
      return reassignKnowledgeGraphRequest(organizationId, {
        target: review.target,
        knowledgeGraphId: destinationId,
        expectedGroupHash: review.group.hash,
      });
    },
    onSuccess: async (result) => {
      if (!result) return;
      await cache.invalidateQueries({ queryKey: knowledgeGraphKeys.list(organizationId) });
      toast.success(t("knowledge_graphs.reassigned"));
      onClose();
    },
  });
  const preview = useMutation({
    mutationFn: (target: TKnowledgeGraphGroupTarget) =>
      previewKnowledgeGraphAssignment(organizationId, target),
    onSuccess: (group, target) => {
      setReview({ group, target });
      setDestinationId("");
      save.reset();
    },
  });
  const busy = save.isPending || preview.isPending;
  const error = preview.error ?? save.error;
  const currentName =
    graphs.find(({ id }) => id === review?.group.knowledgeGraphId)?.name ?? review?.group.knowledgeGraphId;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}>
      <DialogContent disableCloseOnOutsideClick hideCloseButton={busy}>
        <DialogHeader>
          <DialogTitle>{t("knowledge_graphs.assignments_title")}</DialogTitle>
          <DialogDescription>{t("knowledge_graphs.assignments_description")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {!review && (
            <KnowledgeGraphAssignmentTargetPicker
              organizationId={organizationId}
              disabled={busy}
              onReview={(target) => preview.mutate(target)}
            />
          )}
          {review && (
            <>
              <p className="text-sm">{t("knowledge_graphs.current_graph", { name: currentName })}</p>
              <KnowledgeGraphAffectedReferences
                workspaces={review.group.workspaces}
                datasets={review.group.datasets}
              />
              <Label htmlFor="knowledge-graph-destination">{t("knowledge_graphs.destination")}</Label>
              <Select value={destinationId} onValueChange={setDestinationId} disabled={busy}>
                <SelectTrigger id="knowledge-graph-destination">
                  <SelectValue placeholder={t("knowledge_graphs.choose_destination")} />
                </SelectTrigger>
                <SelectContent>
                  {graphs
                    .filter(({ id }) => id !== review.group.knowledgeGraphId)
                    .map((graph) => (
                      <SelectItem key={graph.id} value={graph.id}>
                        {graph.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <p className="text-sm text-slate-500">{t("knowledge_graphs.destination_help")}</p>
            </>
          )}
          {error && <p role="alert">{getV3ApiErrorMessage(error, t("knowledge_graphs.reassign_failed"))}</p>}
          {review && error && (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => preview.mutate(review.target)}>
              {t("knowledge_graphs.review_again")}
            </Button>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {review && (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setReview(null);
                setDestinationId("");
                preview.reset();
                save.reset();
              }}>
              {t("common.back")}
            </Button>
          )}
          {review && (
            <Button
              type="button"
              loading={busy}
              disabled={!destinationId || Boolean(error)}
              onClick={() => save.mutate()}>
              {t("knowledge_graphs.reassign_group")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
