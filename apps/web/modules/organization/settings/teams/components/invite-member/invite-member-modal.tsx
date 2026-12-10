"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TOrganizationRole } from "@formbricks/types/memberships";
import { TOrganizationTeam } from "@/modules/ee/teams/team-list/types/team";
import { TInvitee } from "@/modules/organization/settings/teams/types/invites";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { TabToggle } from "@/modules/ui/components/tab-toggle";
import { BulkInviteTab } from "./bulk-invite-tab";
import { IndividualInviteTab } from "./individual-invite-tab";

interface InviteMemberModalProps {
  open: boolean;
  setOpen: (v: boolean) => void;
  onSubmit: (data: TInvitee[]) => Promise<boolean>;
  teams: TOrganizationTeam[];
  organizationId: string;
  isAccessControlAllowed: boolean;
  isFormbricksCloud: boolean;
  isDashboardViewerRoleEnabled: boolean;
  membershipRole?: TOrganizationRole;
  isOwnerOrManager: boolean;
  isTeamAdmin: boolean;
  userAdminTeamIds?: string[];
  enterpriseLicenseRequestFormUrl: string;
  isBulkInviteAllowed: boolean;
  /** The CSV import also sets Member attributes (ENG-7475). */
  isMemberAttributesEnabled?: boolean;
}

export const InviteMemberModal = ({
  open,
  setOpen,
  onSubmit,
  teams,
  organizationId,
  isAccessControlAllowed,
  isFormbricksCloud,
  isDashboardViewerRoleEnabled,
  membershipRole,
  isOwnerOrManager,
  isTeamAdmin,
  userAdminTeamIds,
  enterpriseLicenseRequestFormUrl,
  isBulkInviteAllowed,
  isMemberAttributesEnabled = false,
}: Readonly<InviteMemberModalProps>) => {
  const [type, setType] = useState<"individual" | "bulk">("individual");

  const { t } = useTranslation();

  const showTeamAdminRestrictions = !isOwnerOrManager && isTeamAdmin;

  const filteredTeams =
    showTeamAdminRestrictions && userAdminTeamIds
      ? teams.filter((team) => userAdminTeamIds.includes(team.id))
      : teams;

  const tabs = {
    individual: (
      <IndividualInviteTab
        setOpen={setOpen}
        onSubmit={onSubmit}
        teams={filteredTeams}
        organizationId={organizationId}
        isAccessControlAllowed={isAccessControlAllowed}
        isFormbricksCloud={isFormbricksCloud}
        isDashboardViewerRoleEnabled={isDashboardViewerRoleEnabled}
        membershipRole={membershipRole}
        showTeamAdminRestrictions={showTeamAdminRestrictions}
        enterpriseLicenseRequestFormUrl={enterpriseLicenseRequestFormUrl}
      />
    ),
    bulk: (
      <BulkInviteTab
        setOpen={setOpen}
        onSubmit={onSubmit}
        teams={filteredTeams}
        organizationId={organizationId}
        isAccessControlAllowed={isAccessControlAllowed}
        isFormbricksCloud={isFormbricksCloud}
        isDashboardViewerRoleEnabled={isDashboardViewerRoleEnabled}
        isBulkInviteAllowed={isBulkInviteAllowed}
        isMemberAttributesEnabled={isMemberAttributesEnabled}
        membershipRole={membershipRole}
        enterpriseLicenseRequestFormUrl={enterpriseLicenseRequestFormUrl}
      />
    ),
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent disableCloseOnOutsideClick unconstrained>
        <DialogHeader>
          <DialogTitle>{t("workspace.settings.teams.invite_member")}</DialogTitle>
          <DialogDescription>{t("workspace.settings.teams.invite_member_description")}</DialogDescription>
        </DialogHeader>

        <DialogBody className="flex min-h-0 flex-col gap-6 overflow-y-auto">
          {!showTeamAdminRestrictions && (
            <TabToggle
              id="type"
              options={[
                { value: "individual", label: t("workspace.settings.teams.individual") },
                { value: "bulk", label: t("workspace.settings.teams.bulk_invite") },
              ]}
              onChange={(inviteType) => setType(inviteType)}
              defaultSelected={type}
            />
          )}
          {showTeamAdminRestrictions ? tabs.individual : tabs[type]}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};
