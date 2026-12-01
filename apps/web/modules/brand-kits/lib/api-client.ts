import { buildApiUrl, getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import type { TBrandKitOption } from "./kit-look";

const workspacePath = (workspaceId: string) => `/api/internal/workspaces/${encodeURIComponent(workspaceId)}`;

/** The kits the caller may use in the workspace, for its pickers (ENG-7663). */
export const fetchWorkspaceBrandKits = ({
  workspaceId,
  signal,
}: {
  workspaceId: string;
  signal?: AbortSignal;
}): Promise<TBrandKitOption[]> =>
  getApiData<TBrandKitOption[]>(buildApiUrl(`${workspacePath(workspaceId)}/brand-kits`), { signal });

/** Make the kit the workspace's Workspace default kit. */
export const setWorkspaceDefaultBrandKit = ({
  workspaceId,
  brandKitId,
}: {
  workspaceId: string;
  brandKitId: string;
}): Promise<{ workspaceId: string; defaultBrandKitId: string }> =>
  sendApiRequest(buildApiUrl(`${workspacePath(workspaceId)}/default-brand-kit`), {
    method: "PUT",
    body: { brandKitId },
  });
