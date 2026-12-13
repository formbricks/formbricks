"use client";

import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { PlusIcon } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { SettingsTable, type TSettingsTableColumn } from "@/modules/ui/components/settings-table";
import {
  type TKnowledgeGraphSummary,
  knowledgeGraphKeys,
  listKnowledgeGraphWorkspaces,
  listKnowledgeGraphs,
} from "../lib/api-client";
import { KnowledgeGraphEditor } from "./graph-editor";

/** Module level, as Feedback Datasets and Contact Directories do (Sonar typescript:S6478). */
const getKnowledgeGraphColumns = ({
  t,
  workspaceCounts,
  onManage,
}: Readonly<{
  t: TFunction;
  workspaceCounts: Map<string, number>;
  onManage: (graph: TKnowledgeGraphSummary) => void;
}>): TSettingsTableColumn<TKnowledgeGraphSummary>[] => [
  {
    id: "name",
    header: t("common.name"),
    headerClassName: "w-[55%]",
    cellClassName: "font-medium text-slate-900",
    skeletonWidth: "w-32",
    cell: (graph) => (
      <span className="inline-flex items-center gap-2">
        {graph.name}
        {graph.isDefault && <Badge type="gray" size="tiny" text={t("knowledge_graphs.default")} />}
      </span>
    ),
  },
  {
    id: "workspaces",
    header: t("common.workspaces"),
    headerClassName: "w-[25%]",
    skeletonWidth: "w-8",
    cell: (graph) => workspaceCounts.get(graph.id) ?? 0,
  },
  {
    id: "actions",
    header: null,
    srLabel: t("common.actions"),
    headerClassName: "w-[20%]",
    cell: (graph) => (
      <div className="flex justify-end">
        <Button size="sm" variant="secondary" onClick={() => onManage(graph)}>
          {t("common.manage")}
        </Button>
      </div>
    ),
  },
];

/** Which dialog is open. Holds the graph's id only: the graph itself stays in the query cache. */
type TOpenDialog = { kind: "create" } | { kind: "manage"; graphId: string } | null;

export const KnowledgeGraphList = ({ organizationId }: Readonly<{ organizationId: string }>) => {
  const { t } = useTranslation();
  const [openDialog, setOpenDialog] = useState<TOpenDialog>(null);
  const graphs = useQuery({
    queryKey: knowledgeGraphKeys.list(organizationId),
    queryFn: ({ signal }) => listKnowledgeGraphs(organizationId, signal),
  });
  const assignments = useQuery({
    queryKey: knowledgeGraphKeys.workspaces(organizationId),
    queryFn: ({ signal }) => listKnowledgeGraphWorkspaces(organizationId, signal),
  });
  const workspaces = assignments.data ?? [];
  // `?graphId=` (from the Topics page) opens that graph's settings once it is listed, until a dialog
  // is opened or closed here.
  const linkedGraphId = useSearchParams().get("graphId");
  const [linkHandled, setLinkHandled] = useState(false);
  const linkedDialog: TOpenDialog =
    !linkHandled && linkedGraphId && graphs.data?.some((graph) => graph.id === linkedGraphId)
      ? { kind: "manage", graphId: linkedGraphId }
      : null;
  const dialog = openDialog ?? linkedDialog;
  const showDialog = (next: TOpenDialog) => {
    setLinkHandled(true);
    setOpenDialog(next);
  };
  const workspaceCounts = new Map<string, number>();
  for (const workspace of workspaces) {
    workspaceCounts.set(
      workspace.knowledgeGraphId,
      (workspaceCounts.get(workspace.knowledgeGraphId) ?? 0) + 1
    );
  }

  return (
    <SettingsCard
      title={t("knowledge_graphs.title")}
      description={t("knowledge_graphs.description")}
      bodyVariant="flush">
      {/* The table runs edge to edge, so the controls above it carry the card's gutter themselves. */}
      <div className="mb-4 flex items-center justify-end gap-2 px-4 pt-4">
        <Button
          size="sm"
          disabled={!graphs.data || !assignments.data}
          onClick={() => showDialog({ kind: "create" })}>
          <PlusIcon aria-hidden="true" />
          {t("knowledge_graphs.create")}
        </Button>
      </div>

      {graphs.isError || assignments.isError ? (
        <div className="px-4 pb-4">
          <Alert variant="error">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              {getV3ApiErrorMessage(graphs.error ?? assignments.error, t("knowledge_graphs.load_failed"))}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void Promise.all([graphs.refetch(), assignments.refetch()])}>
                {t("common.try_again")}
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : (
        <SettingsTable
          columns={getKnowledgeGraphColumns({
            t,
            workspaceCounts,
            onManage: (graph) => showDialog({ kind: "manage", graphId: graph.id }),
          })}
          rows={graphs.data ?? []}
          getRowId={(graph) => graph.id}
          emptyMessage={t("knowledge_graphs.empty_state")}
          isLoading={graphs.isPending || assignments.isPending}
          aria-label={t("knowledge_graphs.title")}
        />
      )}

      {graphs.data && assignments.data && dialog ? (
        <KnowledgeGraphEditor
          key={dialog.kind === "manage" ? dialog.graphId : "create"}
          organizationId={organizationId}
          graphId={dialog.kind === "manage" ? dialog.graphId : null}
          graphs={graphs.data}
          workspaces={workspaces}
          onClose={() => showDialog(null)}
        />
      ) : null}
    </SettingsCard>
  );
};
