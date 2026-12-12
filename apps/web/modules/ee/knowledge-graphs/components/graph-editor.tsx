"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NetworkIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { ZodError } from "zod";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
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
import { FieldError } from "@/modules/ui/components/field-error";
import {
  FormControl,
  FormDescription,
  FormError,
  FormField,
  FormItem,
  FormLabel,
} from "@/modules/ui/components/form";
import { IdBadge } from "@/modules/ui/components/id-badge";
import { Input } from "@/modules/ui/components/input";
import { MultiSelect } from "@/modules/ui/components/multi-select";
import { Skeleton } from "@/modules/ui/components/skeleton";
import {
  type TKnowledgeGraph,
  type TKnowledgeGraphSummary,
  createKnowledgeGraphRequest,
  knowledgeGraphKeys,
  previewKnowledgeGraphAssignment,
  readKnowledgeGraph,
  reassignKnowledgeGraphRequest,
  setDefaultKnowledgeGraphRequest,
  updateKnowledgeGraphRequest,
} from "../lib/api-client";
import {
  EMPTY_KNOWLEDGE_GRAPH_DOCUMENT,
  KNOWLEDGE_GRAPH_LIMITS,
  ZKnowledgeGraphDocument,
  ZKnowledgeGraphName,
} from "../lib/document";
import { prepareKnowledgeGraphUpdate } from "../lib/editor-input";
import { type TKnowledgeGraphFormData, getKnowledgeGraphFormSchema } from "../lib/graph-form";
import type { TKnowledgeGraphWorkspace } from "../lib/workspace-assignments";
import { KnowledgeGraphArchiveDialog } from "./archive-dialog";
import { KnowledgeGraphContentFiles } from "./content-file-controls";
import { KnowledgeGraphDocumentEditor } from "./document-editor";

type TMove = { workspaceId: string; toGraphId: string };
/**
 * Workspaces and datasets that move only because they share a Feedback Dataset with a chosen workspace,
 * and each chosen workspace's group hash as the user reviewed it.
 */
type TCoupled = { workspaces: string[]; datasets: string[]; hashes: Map<string, string> };

const KnowledgeGraphForm = ({
  organizationId,
  graph,
  graphs,
  workspaces,
  onClose,
  onArchive,
}: Readonly<{
  organizationId: string;
  graph?: TKnowledgeGraph;
  graphs: TKnowledgeGraphSummary[];
  workspaces: TKnowledgeGraphWorkspace[];
  onClose: () => void;
  onArchive: () => void;
}>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const queryClient = useQueryClient();
  // Content and its comparison token are one editing snapshot, even if the query refetches. It advances
  // only on a write this dialog made, so a retry after a partial save diffs against what the server has.
  const [baseline, setBaseline] = useState(graph);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [importing, setImporting] = useState(false);
  const [coupled, setCoupled] = useState<TCoupled | null>(null);

  const graphNames = useMemo(() => new Map(graphs.map((item) => [item.id, item.name])), [graphs]);
  const defaultGraphId = graphs.find((item) => item.isDefault)?.id;
  const isDefault = Boolean(graph?.isDefault);
  const initialWorkspaceIds = useMemo(
    () => (graph ? workspaces.filter((ws) => ws.knowledgeGraphId === graph.id).map((ws) => ws.id) : []),
    [graph, workspaces]
  );
  // The workspaces the server has on this graph: the page's list, plus every move this dialog completed,
  // so a retry after a failed move doesn't redo the done ones or forget to undo them.
  const [assignedWorkspaceIds, setAssignedWorkspaceIds] = useState(initialWorkspaceIds);

  // Errors show once Save is pressed, then follow each change (react-hook-form's default), so a new empty
  // section isn't flagged while it is being filled in.
  const form = useForm<TKnowledgeGraphFormData>({
    resolver: zodResolver(getKnowledgeGraphFormSchema(t)),
    defaultValues: {
      name: graph?.name ?? "",
      workspaceIds: initialWorkspaceIds,
      document: graph?.document ?? EMPTY_KNOWLEDGE_GRAPH_DOCUMENT,
    },
  });
  const { control, handleSubmit, setError, clearErrors, formState } = form;

  // As in Contact Directories: a workspace in another graph is listed but can't be picked here; it has
  // to leave that graph first. Workspaces on the default graph are free, and one taken off this graph
  // goes back to the default. On the default graph itself its workspaces can't be removed.
  const workspaceOptions = workspaces
    .map((ws) => {
      const inOtherGraph = ws.knowledgeGraphId !== graph?.id && ws.knowledgeGraphId !== defaultGraphId;
      return {
        value: ws.id,
        label: ws.name,
        disabled: inOtherGraph,
        description: inOtherGraph
          ? t("knowledge_graphs.workspace_in_graph", { name: graphNames.get(ws.knowledgeGraphId) ?? "" })
          : undefined,
        locked: isDefault && initialWorkspaceIds.includes(ws.id),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));

  const moves = (workspaceIds: string[], graphId: string): TMove[] => {
    const added = workspaceIds.filter((id) => !assignedWorkspaceIds.includes(id));
    const removed = isDefault ? [] : assignedWorkspaceIds.filter((id) => !workspaceIds.includes(id));
    return [
      ...added.map((workspaceId) => ({ workspaceId, toGraphId: graphId })),
      ...(defaultGraphId ? removed.map((workspaceId) => ({ workspaceId, toGraphId: defaultGraphId })) : []),
    ];
  };

  /** What else moves with the chosen workspaces because they share a Feedback Dataset. */
  const findCoupled = async (workspaceIds: string[]): Promise<TCoupled> => {
    const chosen = new Set(moves(workspaceIds, graph?.id ?? "").map((move) => move.workspaceId));
    const coupledWorkspaces = new Map<string, string>();
    const coupledDatasets = new Map<string, string>();
    const hashes = new Map<string, string>();
    for (const workspaceId of chosen) {
      const group = await previewKnowledgeGraphAssignment(organizationId, {
        type: "workspace",
        id: workspaceId,
      });
      hashes.set(workspaceId, group.hash);
      for (const ws of group.workspaces) if (!chosen.has(ws.id)) coupledWorkspaces.set(ws.id, ws.name);
      for (const ds of group.datasets) coupledDatasets.set(ds.id, ds.name);
    }
    return { workspaces: [...coupledWorkspaces.values()], datasets: [...coupledDatasets.values()], hashes };
  };

  const save = useMutation({
    mutationFn: async (values: TKnowledgeGraphFormData): Promise<"saved" | "confirm" | null> => {
      let saved: TKnowledgeGraph;
      let reviewed = coupled;
      try {
        if (!reviewed) {
          reviewed = await findCoupled(values.workspaceIds);
          if (reviewed.workspaces.length > 0) {
            setCoupled(reviewed);
            return "confirm";
          }
        }
        if (baseline) {
          const update = prepareKnowledgeGraphUpdate(baseline, values);
          saved =
            update.name === undefined && update.document === undefined
              ? baseline
              : await updateKnowledgeGraphRequest(baseline.id, update);
        } else {
          saved = await createKnowledgeGraphRequest(organizationId, {
            name: ZKnowledgeGraphName.parse(values.name),
            document: ZKnowledgeGraphDocument.parse(values.document),
            idempotencyKey,
          });
        }
        if (saved !== baseline) setBaseline(saved);
      } catch (error) {
        if (!(error instanceof ZodError)) throw error;
        // The field rules passed, so what is left is the content as a whole (characters, size, IDs).
        setError("document", { message: t("knowledge_graphs.invalid_document") });
        return null;
      }
      // A group moves as a whole. It moves only as the user reviewed it: if its membership changed since,
      // the server refuses the stale hash and the next Save reviews the group again.
      for (const move of moves(values.workspaceIds, saved.id)) {
        const group = await previewKnowledgeGraphAssignment(organizationId, {
          type: "workspace",
          id: move.workspaceId,
        });
        if (group.knowledgeGraphId !== move.toGraphId) {
          await reassignKnowledgeGraphRequest(organizationId, {
            target: { type: "workspace", id: move.workspaceId },
            knowledgeGraphId: move.toGraphId,
            expectedGroupHash: reviewed.hashes.get(move.workspaceId) ?? group.hash,
          });
        }
        const movedIds = new Set(group.workspaceIds);
        setAssignedWorkspaceIds((previous) =>
          move.toGraphId === saved.id
            ? [...new Set([...previous, ...group.workspaceIds])]
            : previous.filter((id) => !movedIds.has(id))
        );
      }
      return "saved";
    },
    onSuccess: async (result) => {
      if (result !== "saved") return;
      await queryClient.invalidateQueries({ queryKey: knowledgeGraphKeys.list(organizationId) });
      // Workspace counts come from the server-rendered page.
      router.refresh();
      toast.success(t("knowledge_graphs.saved"));
      onClose();
    },
    // As in the Contact Directory dialog: a save the server refuses is a toast, field rules sit at the field.
    // The reviewed groups are dropped with it, so the next Save reviews them against the server again.
    onError: (error) => {
      setCoupled(null);
      toast.error(getV3ApiErrorMessage(error, t("knowledge_graphs.save_failed")));
    },
  });

  // Nothing moves now: only new workspaces and datasets, and workspaces taken off a graph, land here.
  const makeDefault = useMutation({
    mutationFn: async (graphId: string) => {
      await setDefaultKnowledgeGraphRequest(graphId);
      // Setting the default writes this graph, so its edit token moves; unsaved form values stay.
      return readKnowledgeGraph(graphId);
    },
    onSuccess: async (updated) => {
      setBaseline((previous) =>
        previous ? { ...previous, isDefault: updated.isDefault, updatedAt: updated.updatedAt } : previous
      );
      await queryClient.invalidateQueries({ queryKey: knowledgeGraphKeys.all });
      router.refresh();
      toast.success(t("knowledge_graphs.default_set", { name: baseline?.name ?? "" }));
    },
    onError: (error) => toast.error(getV3ApiErrorMessage(error, t("knowledge_graphs.save_failed"))),
  });

  const busy = save.isPending || importing || makeDefault.isPending;
  let submitLabel = baseline ? t("common.save") : t("common.create");
  if (coupled) submitLabel = t("knowledge_graphs.save_and_move");

  return (
    <FormProvider {...form}>
      <form className="contents" noValidate onSubmit={handleSubmit((values) => save.mutate(values))}>
        <DialogBody className="flex flex-col gap-5">
          <FormField
            control={control}
            name="name"
            render={({ field, fieldState: { error } }) => (
              <FormItem>
                <FormLabel>{t("common.name")}</FormLabel>
                <FormControl>
                  <Input maxLength={KNOWLEDGE_GRAPH_LIMITS.nameCharacters} disabled={busy} {...field} />
                </FormControl>
                {error?.message ? <FormError className="text-left">{error.message}</FormError> : null}
              </FormItem>
            )}
          />

          <FormField
            control={control}
            name="workspaceIds"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("common.workspaces")}</FormLabel>
                <FormDescription className="text-sm">{t("knowledge_graphs.workspaces_help")}</FormDescription>
                <MultiSelect
                  options={workspaceOptions}
                  value={field.value}
                  disabled={busy}
                  onChange={(selected) => {
                    field.onChange(selected);
                    setCoupled(null);
                  }}
                  placeholder={t("knowledge_graphs.select_workspaces")}
                  containerClassName="focus-within:ring-0 focus-within:ring-offset-0"
                />
                {coupled && (
                  <Alert variant="warning">
                    <AlertDescription>
                      {t("knowledge_graphs.moves_together", {
                        workspaces: coupled.workspaces.join(", "),
                        datasets: coupled.datasets.join(", "),
                      })}
                    </AlertDescription>
                  </Alert>
                )}
              </FormItem>
            )}
          />

          <FormField
            control={control}
            name="document"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("knowledge_graphs.content")}</FormLabel>
                <FormDescription className="text-sm">{t("knowledge_graphs.content_help")}</FormDescription>
                <KnowledgeGraphDocumentEditor
                  document={field.value}
                  onChange={field.onChange}
                  errors={formState.errors.document}
                  disabled={busy}
                />
                <FieldError
                  message={formState.errors.document?.message ?? formState.errors.document?.sections?.message}
                />
                <KnowledgeGraphContentFiles
                  savedDocument={baseline?.document}
                  savedName={baseline?.name}
                  disabled={busy}
                  onImport={(content) => {
                    field.onChange(content);
                    clearErrors("document");
                  }}
                  onBusyChange={setImporting}
                />
              </FormItem>
            )}
          />

          {baseline && <IdBadge id={baseline.id} label={t("knowledge_graphs.graph_id")} variant="column" />}
        </DialogBody>
        <DialogFooter>
          {baseline && (
            <div className="flex w-full flex-row gap-2">
              <Button type="button" variant="destructive" disabled={busy} onClick={onArchive}>
                {t("knowledge_graphs.archive_title")}
              </Button>
              {!isDefault && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  loading={makeDefault.isPending}
                  onClick={() => makeDefault.mutate(baseline.id)}>
                  {t("knowledge_graphs.set_as_default")}
                </Button>
              )}
            </div>
          )}
          <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" loading={save.isPending} disabled={importing}>
            {submitLabel}
          </Button>
        </DialogFooter>
      </form>
    </FormProvider>
  );
};

/** Placeholder in the shape of the form while the graph loads. */
const KnowledgeGraphFormSkeleton = () => {
  const { t } = useTranslation();
  return (
    <DialogBody className="flex flex-col gap-5" aria-busy="true">
      <span className="sr-only">{t("common.loading")}</span>
      <div className="space-y-2">
        <Skeleton className="h-4 w-16 rounded-md" />
        <Skeleton className="h-10 w-full rounded-md" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-4 w-24 rounded-md" />
        <Skeleton className="h-3 w-3/4 rounded-md" />
        <Skeleton className="h-10 w-full rounded-md" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-4 w-20 rounded-md" />
        <Skeleton className="h-3 w-2/3 rounded-md" />
        <div className="flex gap-2">
          <Skeleton className="h-8 w-28 rounded-md" />
          <Skeleton className="h-8 w-28 rounded-md" />
        </div>
        <Skeleton className="h-48 w-full rounded-lg" />
      </div>
    </DialogBody>
  );
};

/** One dialog to create or manage a Knowledge Graph, laid out like Contact Directories and Feedback Datasets. */
export const KnowledgeGraphEditor = ({
  organizationId,
  graphId,
  graphs,
  workspaces,
  onClose,
}: Readonly<{
  organizationId: string;
  graphId: string | null;
  graphs: TKnowledgeGraphSummary[];
  workspaces: TKnowledgeGraphWorkspace[];
  onClose: () => void;
}>) => {
  const { t } = useTranslation();
  const [archiving, setArchiving] = useState(false);
  const graph = useQuery({
    queryKey: knowledgeGraphKeys.detail(organizationId, graphId ?? "new"),
    queryFn: ({ signal }) => readKnowledgeGraph(graphId!, signal),
    enabled: graphId !== null,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const summary = graphs.find((item) => item.id === graphId);

  // Archived from here: the graph leaves the list, so this dialog closes with it.
  useEffect(() => {
    if (graphId && !summary) onClose();
  }, [graphId, summary, onClose]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}>
      <DialogContent disableCloseOnOutsideClick>
        <DialogHeader>
          <NetworkIcon aria-hidden="true" />
          <DialogTitle>
            {graphId && summary
              ? t("knowledge_graphs.settings_title", { name: summary.name })
              : t("knowledge_graphs.create")}
          </DialogTitle>
          <DialogDescription>{t("knowledge_graphs.description")}</DialogDescription>
        </DialogHeader>
        {graphId && !graph.data && graph.isError && (
          <DialogBody>
            <Alert variant="error">
              <AlertDescription>
                {getV3ApiErrorMessage(graph.error, t("knowledge_graphs.load_failed"))}
              </AlertDescription>
            </Alert>
          </DialogBody>
        )}
        {graphId && !graph.data && !graph.isError && <KnowledgeGraphFormSkeleton />}
        {(!graphId || graph.data) && (
          <KnowledgeGraphForm
            organizationId={organizationId}
            graph={graph.data}
            graphs={graphs}
            workspaces={workspaces}
            onClose={onClose}
            onArchive={() => setArchiving(true)}
          />
        )}
      </DialogContent>
      {archiving && summary && (
        <KnowledgeGraphArchiveDialog
          organizationId={organizationId}
          graph={summary}
          graphs={graphs}
          onClose={() => setArchiving(false)}
        />
      )}
    </Dialog>
  );
};
