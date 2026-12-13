"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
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
  type TKnowledgeGraphSummary,
  archiveKnowledgeGraphRequest,
  knowledgeGraphKeys,
  readKnowledgeGraphArchiveImpact,
} from "../lib/api-client";
import { KnowledgeGraphAffectedReferences } from "./affected-references";

export const KnowledgeGraphArchiveDialog = ({
  organizationId,
  graph,
  graphs,
  onClose,
  onArchived,
}: Readonly<{
  organizationId: string;
  graph: TKnowledgeGraphSummary;
  graphs: TKnowledgeGraphSummary[];
  onClose: () => void;
  onArchived: () => void;
}>) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const [replacementId, setReplacementId] = useState("");
  const impact = useQuery({
    queryKey: knowledgeGraphKeys.archive(organizationId, graph.id),
    queryFn: ({ signal }) => readKnowledgeGraphArchiveImpact(graph.id, signal),
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const requiresReplacement = Boolean(
    impact.data && (impact.data.isDefault || impact.data.workspaceIds.length || impact.data.datasetIds.length)
  );
  const save = useMutation({
    mutationFn: async () => {
      if (!impact.data) return;
      return archiveKnowledgeGraphRequest(graph.id, {
        expectedImpactHash: impact.data.hash,
        ...(replacementId ? { replacementKnowledgeGraphId: replacementId } : {}),
      });
    },
    onSuccess: async (result) => {
      if (!result) return;
      // Close after the successful write; refresh the lists without rereading the archived graph.
      onArchived();
      await Promise.all([
        cache.invalidateQueries({ queryKey: knowledgeGraphKeys.list(organizationId) }),
        cache.invalidateQueries({ queryKey: knowledgeGraphKeys.workspaces(organizationId) }),
      ]);
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}>
      <DialogContent disableCloseOnOutsideClick hideCloseButton={save.isPending}>
        <DialogHeader>
          <DialogTitle>{t("knowledge_graphs.archive_title")}</DialogTitle>
          <DialogDescription>
            {t("knowledge_graphs.archive_description", { name: impact.data?.name ?? graph.name })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {impact.isPending && <output>{t("common.loading")}</output>}
          {impact.isError && (
            <p role="alert">{getV3ApiErrorMessage(impact.error, t("knowledge_graphs.load_failed"))}</p>
          )}
          {impact.data && (
            <>
              <KnowledgeGraphAffectedReferences
                workspaces={impact.data.workspaces}
                datasets={impact.data.datasets}
              />
              {requiresReplacement && (
                <>
                  <Label htmlFor="knowledge-graph-replacement">{t("knowledge_graphs.replacement")}</Label>
                  <Select value={replacementId} onValueChange={setReplacementId} disabled={save.isPending}>
                    <SelectTrigger id="knowledge-graph-replacement">
                      <SelectValue placeholder={t("knowledge_graphs.choose_replacement")} />
                    </SelectTrigger>
                    <SelectContent>
                      {graphs
                        .filter(({ id }) => id !== graph.id)
                        .map((candidate) => (
                          <SelectItem key={candidate.id} value={candidate.id}>
                            {candidate.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <p className="text-sm text-slate-500">{t("knowledge_graphs.archive_replacement_help")}</p>
                </>
              )}
            </>
          )}
          {save.isError && (
            <p role="alert">{getV3ApiErrorMessage(save.error, t("knowledge_graphs.archive_failed"))}</p>
          )}
          {(impact.isError || save.isError) && (
            <Button
              type="button"
              variant="secondary"
              disabled={impact.isFetching || save.isPending}
              onClick={() => {
                save.reset();
                void impact.refetch();
              }}>
              {t("knowledge_graphs.review_again")}
            </Button>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={save.isPending} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            loading={save.isPending}
            disabled={
              !impact.data ||
              impact.isFetching ||
              impact.isError ||
              save.isError ||
              (requiresReplacement && !replacementId)
            }
            onClick={() => save.mutate()}>
            {requiresReplacement ? t("knowledge_graphs.archive_replace") : t("common.archive")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
