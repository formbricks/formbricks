"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { retryUnlessClientError, v3RetryDelay } from "@/modules/api/lib/v3-client";
import {
  fetchBrandKitPreviewCss,
  fetchWorkspaceBrandKits,
  setWorkspaceDefaultBrandKit,
} from "../lib/api-client";
import { brandKitKeys } from "../lib/query";

/** The kits the workspace's pickers offer: the survey editor's Styling tab and the Appearance page. */
export const useWorkspaceBrandKits = ({
  workspaceId,
  enabled = true,
}: Readonly<{ workspaceId: string; enabled?: boolean }>) =>
  useQuery({
    queryKey: brandKitKeys.workspaceList(workspaceId),
    queryFn: ({ signal }) => fetchWorkspaceBrandKits({ workspaceId, signal }),
    enabled,
    retry: retryUnlessClientError(3),
    retryDelay: v3RetryDelay,
  });

/** The compiled CSS of a kit picked in the survey editor, for its preview before the save. */
export const useBrandKitPreviewCss = ({
  workspaceId,
  brandKitId,
  enabled,
}: Readonly<{ workspaceId: string; brandKitId: string; enabled: boolean }>) =>
  useQuery({
    queryKey: brandKitKeys.previewCss(workspaceId, brandKitId),
    queryFn: ({ signal }) => fetchBrandKitPreviewCss({ workspaceId, brandKitId, signal }),
    enabled,
    retry: retryUnlessClientError(3),
    retryDelay: v3RetryDelay,
  });

/**
 * Make a kit the Workspace default kit. The list is refetched afterwards, failed saves included, so the
 * card shows the default the server holds.
 */
export const useSetWorkspaceDefaultBrandKit = ({ workspaceId }: Readonly<{ workspaceId: string }>) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (brandKitId: string) => setWorkspaceDefaultBrandKit({ workspaceId, brandKitId }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: brandKitKeys.workspaceList(workspaceId) }),
  });
};
