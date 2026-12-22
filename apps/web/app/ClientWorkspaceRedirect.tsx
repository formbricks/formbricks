"use client";

import { useEffect } from "react";
import { FORMBRICKS_WORKSPACE_ID_LS, readLocalStorage, removeLocalStorage } from "@/lib/localStorage";
import { openAsNewPage } from "@/lib/page-navigation";

interface ClientWorkspaceRedirectProps {
  readonly userWorkspaceIds: string[];
}

const ClientWorkspaceRedirect = ({ userWorkspaceIds }: ClientWorkspaceRedirectProps) => {
  useEffect(() => {
    if (userWorkspaceIds.length === 0) {
      return;
    }

    const lastWorkspaceId = readLocalStorage(FORMBRICKS_WORKSPACE_ID_LS);

    if (lastWorkspaceId && userWorkspaceIds.includes(lastWorkspaceId)) {
      openAsNewPage(`/workspaces/${lastWorkspaceId}`, { replace: true });
    } else {
      removeLocalStorage(FORMBRICKS_WORKSPACE_ID_LS);
      openAsNewPage(`/workspaces/${userWorkspaceIds[0]}`, { replace: true });
    }
  }, [userWorkspaceIds]);

  return null;
};

export default ClientWorkspaceRedirect;
