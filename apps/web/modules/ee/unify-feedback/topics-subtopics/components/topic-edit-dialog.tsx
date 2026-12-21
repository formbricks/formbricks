"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { type TopicTreeZodType, zCreateTaxonomyTopicRequest } from "@formbricks/api-v3-schemas";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { topicKeys } from "../hooks/use-topics";
import { taxonomyKeys } from "../lib/query";
import { topicActions } from "../lib/topic-copy";
import { topicDestinations, topicPaths } from "../lib/topic-presentation";
import { type TTopicAction, type TTopicEdit, type TTopicScope, editTopic } from "../lib/topics-api-client";

/** `destinationId` is the parent or merge target already picked in the row menu. */
export type TTopicEditSelection = { action: TTopicAction; topicId: string; destinationId?: string };
export const TopicEditDialog = ({
  scope,
  tree,
  selection,
  onClose,
}: Readonly<{
  scope: TTopicScope;
  tree: TopicTreeZodType;
  selection: TTopicEditSelection;
  onClose: () => void;
}>) => {
  const { t } = useTranslation();
  const client = useQueryClient();
  const actions = topicActions(t);
  const node = tree.nodes.find((item) => item.id === selection.topicId);
  const [label, setLabel] = useState(selection.action === "rename" ? (node?.label ?? "") : "");
  const [destination, setDestination] = useState(
    selection.destinationId ?? (selection.action === "add" ? selection.topicId : "")
  );
  const attempt = useRef<{ key: string; mutationId: string } | null>(null);
  const paths = topicPaths(tree);
  const destinations = topicDestinations(tree, selection);
  const needsLabel = selection.action === "add" || selection.action === "rename";
  const needsDestination = ["add", "move", "merge"].includes(selection.action);
  const labelValid = !needsLabel || zCreateTaxonomyTopicRequest.shape.label.safeParse(label.trim()).success;
  const destinationValid = !needsDestination || destinations.some((item) => item.id === destination);
  // A row menu's Add subtopic already knows its parent; only a top-level add picks one here.
  const addsTopLevel = selection.action === "add" && selection.topicId === tree.tree_id;
  const addsSubtopic = selection.action === "add" && !addsTopLevel;
  const showDestination = needsDestination && !addsSubtopic;
  const mutation = useMutation({
    mutationFn: editTopic,
    onSuccess: async (_result, edit) => {
      await client.invalidateQueries({ queryKey: topicKeys.tree(scope) });
      // A new topic starts empty: only a Refresh classifies existing feedback into it.
      if (edit.action === "add")
        toast.success(t("workspace.unify.topic_management.topic_added", { name: edit.body.label }));
      onClose();
      void client.invalidateQueries({ queryKey: taxonomyKeys.all });
    },
    onError: () => client.invalidateQueries({ queryKey: topicKeys.tree(scope) }),
  });
  const submit = () => {
    const common = { ...scope, expectedRevision: tree.revision };
    const key = JSON.stringify({ ...common, selection, label: label.trim(), destination });
    if (attempt.current?.key !== key) attempt.current = { key, mutationId: crypto.randomUUID() };
    const body = { ...common, mutationId: attempt.current.mutationId };
    let edit: TTopicEdit;
    switch (selection.action) {
      case "add":
        edit = { action: "add", body: { ...body, label: label.trim(), parentId: destination } };
        break;
      case "rename":
        edit = { action: "rename", topicId: selection.topicId, body: { ...body, label: label.trim() } };
        break;
      case "move":
        edit = { action: "move", topicId: selection.topicId, body: { ...body, parentId: destination } };
        break;
      case "merge":
        edit = { action: "merge", topicId: selection.topicId, body: { ...body, targetId: destination } };
        break;
      case "remove":
        edit = { action: "remove", topicId: selection.topicId, body };
        break;
    }
    mutation.mutate(edit);
  };
  const canSubmit = Boolean(node) && labelValid && destinationValid && !mutation.isPending;
  const submitRef = useRef<HTMLButtonElement>(null);
  const conflict = mutation.error instanceof V3ApiError && mutation.error.status === 409;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}>
      <DialogContent
        width="narrow"
        disableCloseOnOutsideClick={mutation.isPending}
        // Without a name to type, focus the submit button so Enter confirms right away.
        onOpenAutoFocus={(event) => {
          if (needsLabel) return;
          event.preventDefault();
          submitRef.current?.focus();
        }}>
        <DialogHeader>
          <DialogTitle>
            {addsSubtopic
              ? t("workspace.unify.topic_management.add_subtopic")
              : actions[selection.action].label}
          </DialogTitle>
          <DialogDescription>{actions[selection.action].description}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) submit();
          }}>
          <DialogBody className="space-y-4">
            {/* Rename already shows the name in its field. */}
            {selection.action !== "rename" && !addsTopLevel && (
              <p className="break-words whitespace-pre-wrap text-slate-700">{paths.get(selection.topicId)}</p>
            )}
            {needsLabel && (
              <div className="space-y-2">
                <Label htmlFor="topic-label">{t("workspace.unify.topic_management.label")}</Label>
                <Input
                  id="topic-label"
                  value={label}
                  disabled={mutation.isPending}
                  onChange={(event) => setLabel(event.target.value)}
                />
                {!labelValid && label.length > 0 && (
                  <p className="text-sm text-red-700">
                    {t("workspace.unify.topic_management.invalid_label")}
                  </p>
                )}
              </div>
            )}
            {showDestination && (
              <div className="space-y-2">
                <Label htmlFor="topic-destination">
                  {selection.action === "merge"
                    ? t("workspace.unify.topic_management.merge_target")
                    : t("workspace.unify.topic_management.parent")}
                </Label>
                <Select value={destination} onValueChange={setDestination} disabled={mutation.isPending}>
                  <SelectTrigger id="topic-destination">
                    <SelectValue placeholder={t("workspace.unify.topic_management.choose_destination")} />
                  </SelectTrigger>
                  <SelectContent>
                    {destinations.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.node_type === "root"
                          ? t("workspace.unify.topic_management.top_level")
                          : paths.get(item.id)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {node && mutation.isError && (
              <Alert variant="error">
                <AlertTitle>{t("common.error")}</AlertTitle>
                <AlertDescription>
                  {conflict
                    ? t("workspace.unify.topic_management.conflict")
                    : t("workspace.unify.topic_management.save_failed")}
                </AlertDescription>
              </Alert>
            )}
            {!node && (
              <Alert variant="warning">
                <AlertTitle>{t("common.warning")}</AlertTitle>
                <AlertDescription>{t("workspace.unify.topic_management.topic_gone")}</AlertDescription>
              </Alert>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={mutation.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              variant={selection.action === "remove" ? "destructive" : "default"}
              loading={mutation.isPending}
              ref={submitRef}
              type="submit"
              disabled={!node || !labelValid || !destinationValid}>
              {selection.action === "remove" ? actions.remove.label : t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
