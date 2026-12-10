"use client";

import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import type { TBrandKitEmailDraft } from "../email-style";
import { fetchBrandKitEmailPreview, sendBrandKitTestEmail } from "../lib/api-client";
import { brandKitKeys } from "../lib/query";

/** How long a draft must settle before the preview renders it again: typing a color doesn't render each key. */
export const EMAIL_PREVIEW_DEBOUNCE_MS = 300;

type TKitScope = Readonly<{ organizationId: string; brandKitId: string }>;

/**
 * The Email tab's preview: the sample email rendered on the server from the unsaved draft, once the draft
 * has settled. While a new draft renders, the previous email stays (`placeholderData`), so it doesn't flash.
 */
export const useBrandKitEmailPreview = ({
  organizationId,
  brandKitId,
  draft,
  enabled,
}: TKitScope & {
  draft: TBrandKitEmailDraft;
  /** Off while the Email tab is not shown: Survey tab edits then render nothing. */
  enabled: boolean;
}) => {
  // Debounce a string, not the object: the editor hands over a new draft object on every render.
  const draftJson = useDebouncedValue(JSON.stringify(draft), EMAIL_PREVIEW_DEBOUNCE_MS);
  return useQuery({
    queryKey: brandKitKeys.emailPreview(organizationId, brandKitId, draftJson),
    queryFn: ({ signal }) =>
      fetchBrandKitEmailPreview({
        organizationId,
        brandKitId,
        draft: JSON.parse(draftJson) as TBrandKitEmailDraft,
        signal,
      }),
    enabled,
    placeholderData: keepPreviousData,
    // A draft renders the same until the page reloads; a failed render is retried from the error's button.
    staleTime: Infinity,
    retry: false,
  });
};

/** "Send test email": the draft's sample email to the signed-in user's own address. */
export const useSendBrandKitTestEmail = ({ organizationId, brandKitId }: TKitScope) =>
  useMutation({
    mutationFn: (draft: TBrandKitEmailDraft) => sendBrandKitTestEmail({ organizationId, brandKitId, draft }),
  });
