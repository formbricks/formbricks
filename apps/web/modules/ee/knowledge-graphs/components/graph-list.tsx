"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/modules/ui/components/table";
import { type TKnowledgeGraphSummary, knowledgeGraphKeys, listKnowledgeGraphs } from "../lib/api-client";
import { KnowledgeGraphArchiveDialog } from "./archive-dialog";
import { KnowledgeGraphAssignmentDialog } from "./assignment-dialog";
import { KnowledgeGraphCredentialAccessDialog } from "./credential-access-dialog";
import { KnowledgeGraphEditor } from "./graph-editor";

export const KnowledgeGraphList = ({
  organizationId,
  canManage,
}: Readonly<{ organizationId: string; canManage: boolean }>) => {
  const { t } = useTranslation();
  const [editor, setEditor] = useState<{ graphId: string | null } | null>(null);
  const [archiving, setArchiving] = useState<TKnowledgeGraphSummary | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [credentialAccess, setCredentialAccess] = useState(false);
  const graphs = useQuery({
    queryKey: knowledgeGraphKeys.list(organizationId),
    queryFn: ({ signal }) => listKnowledgeGraphs(organizationId, signal),
  });
  return (
    <>
      <SettingsCard title={t("knowledge_graphs.title")} description={t("knowledge_graphs.description")}>
        <div className="mb-4 flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={!canManage || !graphs.data}
            onClick={() => setCredentialAccess(true)}>
            {t("knowledge_graphs.credential_access")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={!canManage || !graphs.data}
            onClick={() => setAssigning(true)}>
            {t("knowledge_graphs.manage_assignments")}
          </Button>
          <Button type="button" disabled={!canManage} onClick={() => setEditor({ graphId: null })}>
            {t("knowledge_graphs.create")}
          </Button>
        </div>
        {graphs.isPending && <output>{t("common.loading")}</output>}
        {graphs.isError && (
          <p role="alert">{getV3ApiErrorMessage(graphs.error, t("knowledge_graphs.load_failed"))}</p>
        )}
        {graphs.data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("common.name")}</TableHead>
                <TableHead>{t("knowledge_graphs.revision")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("common.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {graphs.data.map((graph) => (
                <TableRow key={graph.id}>
                  <TableCell>
                    {graph.name}
                    {graph.isDefault && (
                      <span className="ml-2 text-xs text-slate-500">{t("knowledge_graphs.default")}</span>
                    )}
                  </TableCell>
                  <TableCell>{graph.revision}</TableCell>
                  <TableCell className="space-x-2 text-right">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={!canManage}
                      onClick={() => setEditor({ graphId: graph.id })}>
                      {t("common.edit")}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={!canManage}
                      onClick={() => setArchiving(graph)}>
                      {t("common.archive")}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SettingsCard>
      {editor && canManage && (
        <KnowledgeGraphEditor
          organizationId={organizationId}
          graphId={editor.graphId}
          onClose={() => setEditor(null)}
        />
      )}
      {archiving && canManage && graphs.data && (
        <KnowledgeGraphArchiveDialog
          organizationId={organizationId}
          graph={archiving}
          graphs={graphs.data}
          onClose={() => setArchiving(null)}
        />
      )}
      {assigning && canManage && graphs.data && (
        <KnowledgeGraphAssignmentDialog
          organizationId={organizationId}
          graphs={graphs.data}
          onClose={() => setAssigning(false)}
        />
      )}
      {credentialAccess && canManage && graphs.data && (
        <KnowledgeGraphCredentialAccessDialog
          organizationId={organizationId}
          graphs={graphs.data}
          onClose={() => setCredentialAccess(false)}
        />
      )}
    </>
  );
};
