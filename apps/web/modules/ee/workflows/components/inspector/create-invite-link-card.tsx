"use client";

import { useTranslation } from "react-i18next";
import type { TCreateInviteCardProps } from "@/modules/ee/workflows/components/inspector/create-invite-card-props";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import {
  WorkflowFieldError,
  WorkflowFieldLabel,
} from "@/modules/ee/workflows/components/inspector/workflow-field";
import type { TInviteLinkOption } from "@/modules/ee/workflows/lib/create-invite-panel";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

interface CreateInviteLinkCardProps extends Pick<
  TCreateInviteCardProps,
  "node" | "isEditable" | "updateConfig" | "problemText"
> {
  /** The survey's Links, or null while they load or can't be read. */
  links: TInviteLinkOption[] | null;
  isLoading: boolean;
}

/**
 * The Link the step's invites belong to (ADR 0116). An archived Link takes no invites, so it is listed only
 * while it is the one picked, which Enable refuses.
 */
export const CreateInviteLinkCard = ({
  node,
  isEditable,
  updateConfig,
  problemText,
  links,
  isLoading,
}: Readonly<CreateInviteLinkCardProps>) => {
  const { t } = useTranslation();
  const { surveyId, distributionId } = node.config;
  const id = `workflow-invite-link-${node.id}`;
  const errorId = `${id}-error`;
  const error = problemText("distributionId");
  const statusLabel: Record<TInviteLinkOption["status"], string | null> = {
    active: null,
    draft: t("common.draft"),
    paused: t("common.paused"),
    archived: t("common.archived"),
  };
  const options = (links ?? []).filter((link) => link.status !== "archived" || link.id === distributionId);

  const renderField = () => {
    if (surveyId === "") {
      return (
        <p className="text-xs text-slate-500">{t("workspace.workflows.create_invite_link_pick_survey")}</p>
      );
    }
    if (isLoading) return <p className="text-xs text-slate-500">{t("common.loading")}</p>;
    if (options.length === 0) {
      return <p className="text-xs text-slate-500">{t("workspace.workflows.create_invite_link_empty")}</p>;
    }
    return (
      <Select
        value={distributionId}
        onValueChange={(next) => updateConfig({ distributionId: next })}
        disabled={!isEditable}>
        <SelectTrigger
          id={id}
          className="h-10 bg-white"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}>
          <SelectValue placeholder={t("workspace.workflows.create_invite_link_placeholder")} />
        </SelectTrigger>
        <SelectContent>
          {options.map((link) => {
            const status = statusLabel[link.status];
            return (
              <SelectItem key={link.id} value={link.id} disabled={link.status === "archived"}>
                {status ? `${link.name} (${status})` : link.name}
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    );
  };

  return (
    <InspectorCard
      title={
        <WorkflowFieldLabel htmlFor={id} isRequired isInvalid={Boolean(error)}>
          {t("workspace.workflows.create_invite_link")}
        </WorkflowFieldLabel>
      }
      description={t("workspace.workflows.create_invite_link_description")}>
      {renderField()}
      {error ? <WorkflowFieldError id={errorId}>{error}</WorkflowFieldError> : null}
    </InspectorCard>
  );
};
