import { useCallback, useMemo, useState } from "react";
import { type TCustomCssDraft, getCustomCssChangeKind } from "@/modules/custom-css/components/lib/draft";
import { brandKitBackgroundUpload } from "../../lib/api-client";
import { type TBrandKitEditorDrafts, getBrandKitUpdateInput } from "../../lib/editor-save";
import type { TBrandKit } from "../../types";

/**
 * Whether the drafts differ from the kit version they are based on. Styling is left out: the form
 * tracks it itself (`formState.isDirty`). Reuses the save's own diff, so what would be sent is what counts.
 */
export const hasUnsavedKitChanges = (
  baseline: TBrandKit,
  drafts: Omit<TBrandKitEditorDrafts, "styling">,
  cssDraft: TCustomCssDraft
): boolean => {
  if (getCustomCssChangeKind(baseline.customCss, cssDraft) !== "unchanged") {
    return true;
  }
  const input = getBrandKitUpdateInput(baseline, { ...drafts, styling: baseline.styling });
  return Object.keys(input).some((key) => key !== "expectedUpdatedAt" && key !== "styling");
};

/**
 * Which of the editor's image uploads are in flight. A field reports each upload's start and end under a key
 * (a field that unmounts mid-upload still reports the end), and Save waits while any is pending. Uploads are
 * counted per key: a field remounted mid-upload (a tab switch) can start a second one under the same key.
 */
export const usePendingUploads = () => {
  const [pending, setPending] = useState<ReadonlyMap<string, number>>(new Map());
  const setUploading = useCallback((key: string, isUploading: boolean) => {
    setPending((current) => {
      const count = Math.max((current.get(key) ?? 0) + (isUploading ? 1 : -1), 0);
      if (count === (current.get(key) ?? 0)) return current;
      const next = new Map(current);
      if (count > 0) next.set(key, count);
      else next.delete(key);
      return next;
    });
  }, []);
  return { isUploading: pending.size > 0, setUploading };
};

/**
 * The background card's upload, filed under the kit, not the workspace the editor previews in (decision
 * 4). The card owns its upload state, so the pending state Save waits on is tracked around the upload.
 */
export const useKitBackgroundUpload = ({
  organizationId,
  brandKitId,
  setUploading,
}: {
  organizationId: string;
  brandKitId: string;
  setUploading: (key: string, isUploading: boolean) => void;
}) =>
  useMemo(() => {
    const upload = brandKitBackgroundUpload({ organizationId, brandKitId });
    return {
      ...upload,
      uploadFile: async (file: File) => {
        setUploading("background", true);
        try {
          return await upload.uploadFile(file);
        } finally {
          setUploading("background", false);
        }
      },
    };
  }, [organizationId, brandKitId, setUploading]);
