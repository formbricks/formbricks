"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { retryUnlessClientError, v3RetryDelay } from "@/modules/api/lib/v3-client";
import {
  type TBrandKitUpdateInput,
  createBrandKit,
  deleteBrandKit,
  fetchBrandKit,
  fetchBrandKits,
  updateBrandKit,
} from "../lib/api-client";
import { brandKitKeys } from "../lib/query";

type TOrganizationScope = Readonly<{ organizationId: string }>;

/** The organization's kits, with where each is the default and how many surveys use it. */
export const useBrandKits = ({ organizationId }: TOrganizationScope) =>
  useQuery({
    queryKey: brandKitKeys.list(organizationId),
    queryFn: ({ signal }) => fetchBrandKits({ organizationId, signal }),
    retry: retryUnlessClientError(3),
    retryDelay: v3RetryDelay,
  });

/** One kit, as the kit editor edits it. */
export const useBrandKit = ({
  organizationId,
  brandKitId,
}: Readonly<{ organizationId: string; brandKitId: string }>) =>
  useQuery({
    queryKey: brandKitKeys.detail(organizationId, brandKitId),
    queryFn: ({ signal }) => fetchBrandKit({ organizationId, brandKitId, signal }),
    retry: retryUnlessClientError(3),
    retryDelay: v3RetryDelay,
  });

/** Any write changes the cards (names, usage, defaults), so the list is refetched after it, failed or not. */
const useInvalidateList = (organizationId: string) => {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: brandKitKeys.list(organizationId) });
};

export const useCreateBrandKit = ({ organizationId }: TOrganizationScope) => {
  const invalidateList = useInvalidateList(organizationId);
  return useMutation({
    mutationFn: ({ name }: { name: string }) => createBrandKit({ organizationId, name }),
    onSettled: invalidateList,
  });
};

/** Rename, or the kit editor's save. The saved kit replaces the cached one, so the editor shows it at once. */
export const useUpdateBrandKit = ({ organizationId }: TOrganizationScope) => {
  const queryClient = useQueryClient();
  const invalidateList = useInvalidateList(organizationId);
  return useMutation({
    mutationFn: ({ brandKitId, input }: { brandKitId: string; input: TBrandKitUpdateInput }) =>
      updateBrandKit({ organizationId, brandKitId, input }),
    onSuccess: ({ kit }) => queryClient.setQueryData(brandKitKeys.detail(organizationId, kit.id), kit),
    onSettled: invalidateList,
  });
};

/** A kit in use is refused with a `brand_kit_in_use` error whose `details` say what uses it. */
export const useDeleteBrandKit = ({ organizationId }: TOrganizationScope) => {
  const invalidateList = useInvalidateList(organizationId);
  return useMutation({
    mutationFn: ({ brandKitId }: { brandKitId: string }) => deleteBrandKit({ organizationId, brandKitId }),
    onSettled: invalidateList,
  });
};
