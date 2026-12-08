"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ZodError } from "zod";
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
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import {
  type TKnowledgeGraph,
  createKnowledgeGraphRequest,
  knowledgeGraphKeys,
  readKnowledgeGraph,
  updateKnowledgeGraphRequest,
} from "../lib/api-client";
import {
  EMPTY_KNOWLEDGE_GRAPH_DOCUMENT,
  KNOWLEDGE_GRAPH_LIMITS,
  ZKnowledgeGraphDocument,
  ZKnowledgeGraphName,
} from "../lib/document";
import { prepareKnowledgeGraphUpdate } from "../lib/editor-input";
import { KnowledgeGraphContentFiles } from "./content-file-controls";
import { KnowledgeGraphDocumentEditor } from "./document-editor";

const KnowledgeGraphForm = ({
  organizationId,
  graph,
  onClose,
}: Readonly<{
  organizationId: string;
  graph?: TKnowledgeGraph;
  onClose: () => void;
}>) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Content and its comparison token are one immutable editing snapshot, even if the query refetches.
  const [baseline] = useState(graph);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(graph?.name ?? "");
  const [document, setDocument] = useState(graph?.document ?? EMPTY_KNOWLEDGE_GRAPH_DOCUMENT);
  const [validationError, setValidationError] = useState(false);
  const [importing, setImporting] = useState(false);
  const save = useMutation({
    mutationFn: async () => {
      setValidationError(false);
      try {
        if (baseline) {
          const update = prepareKnowledgeGraphUpdate(baseline, { name, document });
          if (update.name === undefined && update.document === undefined) return baseline;
          return updateKnowledgeGraphRequest(baseline.id, update);
        }
        return createKnowledgeGraphRequest(organizationId, {
          name: ZKnowledgeGraphName.parse(name),
          document: ZKnowledgeGraphDocument.parse(document),
          idempotencyKey,
        });
      } catch (error) {
        if (!(error instanceof ZodError)) throw error;
        setValidationError(true);
        return null;
      }
    },
    onSuccess: async (saved) => {
      if (!saved) return;
      await queryClient.invalidateQueries({ queryKey: knowledgeGraphKeys.list(organizationId) });
      onClose();
    },
  });

  return (
    <>
      <DialogBody className="space-y-4">
        <Label htmlFor="knowledge-graph-name">{t("knowledge_graphs.name")}</Label>
        <Input
          id="knowledge-graph-name"
          value={name}
          maxLength={KNOWLEDGE_GRAPH_LIMITS.nameCharacters}
          disabled={save.isPending || importing}
          onChange={(event) => setName(event.target.value)}
        />
        <KnowledgeGraphContentFiles
          savedDocument={baseline?.document}
          disabled={save.isPending || importing}
          onImport={(content) => {
            setDocument(content);
            setValidationError(false);
          }}
          onBusyChange={setImporting}
        />
        <KnowledgeGraphDocumentEditor
          document={document}
          onChange={setDocument}
          disabled={save.isPending || importing}
        />
        {validationError && (
          <p role="alert" className="text-sm text-red-700">
            {t("knowledge_graphs.invalid_document")}
          </p>
        )}
        {save.isError && (
          <p role="alert" className="text-sm text-red-700">
            {getV3ApiErrorMessage(save.error, t("knowledge_graphs.save_failed"))}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={save.isPending} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="button" loading={save.isPending} disabled={importing} onClick={() => save.mutate()}>
          {baseline ? t("common.save") : t("common.create")}
        </Button>
      </DialogFooter>
    </>
  );
};

export const KnowledgeGraphEditor = ({
  organizationId,
  graphId,
  onClose,
}: Readonly<{
  organizationId: string;
  graphId: string | null;
  onClose: () => void;
}>) => {
  const { t } = useTranslation();
  const graph = useQuery({
    queryKey: knowledgeGraphKeys.detail(organizationId, graphId ?? "new"),
    queryFn: ({ signal }) => readKnowledgeGraph(graphId!, signal),
    enabled: graphId !== null,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}>
      <DialogContent disableCloseOnOutsideClick>
        <DialogHeader>
          <DialogTitle>{graphId ? t("knowledge_graphs.edit") : t("knowledge_graphs.create")}</DialogTitle>
          <DialogDescription>{t("knowledge_graphs.description")}</DialogDescription>
        </DialogHeader>
        {graphId && !graph.data ? (
          <DialogBody>
            {graph.isError ? (
              <p role="alert">{getV3ApiErrorMessage(graph.error, t("knowledge_graphs.load_failed"))}</p>
            ) : (
              <output>{t("common.loading")}</output>
            )}
          </DialogBody>
        ) : (
          <KnowledgeGraphForm organizationId={organizationId} graph={graph.data} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
};
