"use client";

import { Building2Icon, UserRoundIcon, UsersIcon, XIcon } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TRestrictedAuthor } from "@/modules/survey/visibility/lib/collaborate";
import { getCollaboratorKey, isCappedCollaborator } from "@/modules/survey/visibility/lib/collaborators";
import type { TSurveyCollaborator, TSurveyCollaboratorPermission } from "@/modules/survey/visibility/types";
import { Button } from "@/modules/ui/components/button";
import { InfoTooltip } from "@/modules/ui/components/info-tooltip";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { LevelPicker } from "./level-picker";

interface AccessRowProps {
  Icon: ComponentType<{ className?: string }>;
  name: string;
  detail?: string;
  children: ReactNode;
}

const AccessRow = ({ Icon, name, detail, children }: Readonly<AccessRowProps>) => (
  <li className="flex items-center gap-2 py-2">
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <span
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600"
        aria-hidden="true">
        <Icon className="size-4" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium text-slate-800" title={name}>
          {name}
        </span>
        {detail && (
          <span className="truncate text-xs text-slate-500" title={detail}>
            {detail}
          </span>
        )}
      </span>
    </div>
    <div className="flex shrink-0 items-center gap-1">{children}</div>
  </li>
);

interface CollaboratorRowProps {
  id: string;
  collaborator: TSurveyCollaborator;
  onChangePermission: (permission: TSurveyCollaboratorPermission) => void;
  onRemove: () => void;
}

const CollaboratorRow = ({
  id,
  collaborator,
  onChangePermission,
  onRemove,
}: Readonly<CollaboratorRowProps>) => {
  const { t } = useTranslation();
  const { name } = collaborator;
  const isTeam = collaborator.type === "team";
  const isCapped = isCappedCollaborator(collaborator);

  return (
    <AccessRow
      Icon={isTeam ? UsersIcon : UserRoundIcon}
      name={name}
      detail={isTeam ? t("common.count_members", { count: collaborator.memberCount }) : collaborator.email}>
      {isCapped && (
        <InfoTooltip label={t("workspace.surveys.visibility.why_read_only")}>
          {isTeam
            ? t("workspace.surveys.visibility.team_capped_at_read", { team: name })
            : t("workspace.surveys.visibility.person_capped_at_read", { name })}
        </InfoTooltip>
      )}
      <LevelPicker
        id={id}
        aria-label={t("workspace.surveys.visibility.access_level_of", { name })}
        // What they get, not what was chosen: the (i) beside it says why.
        value={isCapped ? "read" : collaborator.permission}
        collaborator={collaborator}
        onChange={onChangePermission}
      />
      <TooltipRenderer tooltipContent={t("workspace.surveys.visibility.remove_access")}>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="shrink-0"
          aria-label={t("workspace.surveys.visibility.remove_access_of", { name })}
          onClick={onRemove}>
          <XIcon className="size-4" />
        </Button>
      </TooltipRenderer>
    </AccessRow>
  );
};

const FixedLevel = ({ children }: Readonly<{ children: ReactNode }>) => (
  <span className="px-2 text-sm text-slate-500">{children}</span>
);

interface AccessListProps {
  id: string;
  /** The survey's owner by name; `null` when they no longer have an account. */
  ownerName: string | null;
  author: TRestrictedAuthor;
  collaborators: readonly TSurveyCollaborator[];
  onChangePermission: (collaborator: TSurveyCollaborator, permission: TSurveyCollaboratorPermission) => void;
  onRemove: (collaborator: TSurveyCollaborator) => void;
}

/** "Who has access" to a restricted survey: its owner, the collaborators, and the organization's own. */
export const AccessList = ({
  id,
  ownerName,
  author,
  collaborators,
  onChangePermission,
  onRemove,
}: Readonly<AccessListProps>) => {
  const { t } = useTranslation();

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-1">
      <h3 id={`${id}-title`} className="text-sm font-medium text-slate-800">
        {t("workspace.surveys.visibility.who_has_access")}
      </h3>
      <ul className="divide-y divide-slate-100">
        {ownerName && (
          <AccessRow
            Icon={UserRoundIcon}
            name={
              author.kind === "you"
                ? t("workspace.surveys.visibility.name_you", { name: ownerName })
                : ownerName
            }>
            <FixedLevel>{t("workspace.surveys.visibility.owner")}</FixedLevel>
          </AccessRow>
        )}
        {collaborators.map((collaborator) => {
          const key = getCollaboratorKey(collaborator);
          return (
            <CollaboratorRow
              key={key}
              id={`${id}-${key}`}
              collaborator={collaborator}
              onChangePermission={(permission) => onChangePermission(collaborator, permission)}
              onRemove={() => onRemove(collaborator)}
            />
          );
        })}
        <AccessRow
          Icon={Building2Icon}
          name={t("workspace.surveys.visibility.organization_owners_managers")}
          detail={t("workspace.surveys.visibility.can_see_every_survey")}>
          <FixedLevel>{t("workspace.surveys.visibility.full_access")}</FixedLevel>
        </AccessRow>
      </ul>
    </section>
  );
};
