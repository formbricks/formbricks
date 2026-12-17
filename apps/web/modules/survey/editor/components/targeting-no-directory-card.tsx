"use client";

import { UsersIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OrganizationRole } from "@formbricks/database/prisma-browser";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { EditorPanel } from "@/modules/ui/components/editor-panel";

interface TargetingNoDirectoryCardProps {
  membershipRole?: OrganizationRole;
  /** The survey still has a segment with filters, from the directory the workspace left (decision 4). */
  targetsOtherDirectorySegment?: boolean;
}

/**
 * The Target audience card of a workspace with no contact directory (decision 13). Filters target
 * contacts, and the workspace has none until an owner or manager assigns a directory, so the card says
 * that instead of offering filters that would match nobody.
 */
export const TargetingNoDirectoryCard = ({
  membershipRole,
  targetsOtherDirectorySegment = false,
}: Readonly<TargetingNoDirectoryCardProps>) => {
  const { t } = useTranslation();
  const { workspace } = useWorkspace();
  const [open, setOpen] = useState(false);
  const isOwnerOrManager = membershipRole === "owner" || membershipRole === "manager";

  return (
    <EditorPanel
      title={t("workspace.segments.target_audience")}
      icon={UsersIcon}
      open={open}
      onOpenChange={setOpen}
      summary={t("workspace.contacts.no_contact_directory_title")}
      // Its filters, from the directory the workspace left, reach nobody: the warning is inside.
      attention={targetsOtherDirectorySegment ? "warning" : undefined}
      description={t("workspace.segments.pre_segment_users")}>
      {targetsOtherDirectorySegment && (
        <Alert variant="warning" alertRole="status">
          <AlertDescription>
            {t("workspace.segments.segment_from_another_contact_directory")}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col items-center gap-3 py-2 text-center">
        <p className="text-sm text-balance text-slate-600">
          {isOwnerOrManager
            ? t("workspace.contacts.no_contact_directory_admin_description")
            : t("workspace.contacts.no_contact_directory_member_description")}
        </p>
        {isOwnerOrManager && workspace?.organizationId && (
          <Button asChild size="sm">
            <Link href={`/organizations/${workspace.organizationId}/settings/contact-directories`}>
              {t("workspace.contacts.go_to_contact_directories")}
            </Link>
          </Button>
        )}
      </div>
    </EditorPanel>
  );
};
