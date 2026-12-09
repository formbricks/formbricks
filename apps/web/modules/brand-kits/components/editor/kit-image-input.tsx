"use client";

import { type ChangeEvent, type ReactNode, useId, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TAllowedFileExtension } from "@formbricks/types/storage";
import { cn } from "@/lib/cn";
import { showFileUploadErrorToast } from "@/modules/storage/file-upload-error";
import { Button } from "@/modules/ui/components/button";
import { FileDropZone } from "@/modules/ui/components/file-drop-zone";
import { showStorageNotConfiguredToast } from "@/modules/ui/components/storage-not-configured-toast/lib/utils";
import { type TBrandKitUploadTarget, uploadBrandKitImage } from "../../lib/api-client";

const MIME_BY_EXTENSION: Partial<Record<TAllowedFileExtension, string>> = {
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  webp: "image/webp",
  ico: "image/x-icon,image/vnd.microsoft.icon",
};

/** The file input `accept` for these extensions. */
export const getKitImageAccept = (allowedFileExtensions: TAllowedFileExtension[]) =>
  [...new Set(allowedFileExtensions.map((extension) => MIME_BY_EXTENSION[extension]))]
    .filter(Boolean)
    .join(",");

interface UseKitImageUploadOptions {
  allowedFileExtensions: TAllowedFileExtension[];
  /** Checked before uploading; the storage route has its own, larger limit. */
  maxSizeMb?: number;
  tooLargeMessage?: string;
  uploadFailedMessage: string;
  /** Files the image: under the kit (`uploadBrandKitImage`), or in the workspace for a survey's own logo. */
  uploadFile: TKitImageUploadFile;
  isStorageConfigured: boolean;
  onUploaded: (url: string) => void;
  /**
   * Said when an upload starts and ends, so the kit editor can hold Save meanwhile. Called straight from
   * the upload, not an effect: the end still reaches it if the field unmounted mid-upload.
   */
  onUploadingChange?: (isUploading: boolean) => void;
}

export type TKitImageUploadFile = (file: File) => ReturnType<typeof uploadBrandKitImage>;

/**
 * Uploads one kit image picked or dropped: checks its type (a drop skips the input's `accept`), storage
 * and size, then files it under the kit.
 */
export const useKitImageUpload = ({
  allowedFileExtensions,
  maxSizeMb,
  tooLargeMessage,
  uploadFailedMessage,
  uploadFile,
  isStorageConfigured,
  onUploaded,
  onUploadingChange,
}: UseKitImageUploadOptions) => {
  const { t } = useTranslation();
  const [isUploading, setIsUploading] = useState(false);

  const upload = async (file: File) => {
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (!extension || !(allowedFileExtensions as string[]).includes(extension)) {
      toast.error(t("common.invalid_file_type"));
      return;
    }
    if (!isStorageConfigured) {
      showStorageNotConfiguredToast();
      return;
    }
    if (maxSizeMb !== undefined && file.size > maxSizeMb * 1_000_000) {
      toast.error(tooLargeMessage ?? t("common.something_went_wrong"));
      return;
    }
    setIsUploading(true);
    onUploadingChange?.(true);
    try {
      const result = await uploadFile(file);
      if (result.error) {
        showFileUploadErrorToast(result.error, t);
        return;
      }
      onUploaded(result.url);
    } catch {
      toast.error(uploadFailedMessage);
    } finally {
      setIsUploading(false);
      onUploadingChange?.(false);
    }
  };

  return { upload, isUploading };
};

interface KitImageSlotProps {
  /** The stored image, shown with Replace and Remove; without it, the drop zone. */
  image: ReactNode | null;
  accept: string;
  /** The drop zone's line under "Click or drag a file here": size, types, limit. */
  specText: string;
  upload: (file: File) => Promise<void>;
  isUploading: boolean;
  /** Without the plan: no new image, but a stored one can still be removed. */
  isUploadDisabled?: boolean;
  onRemove: () => void;
}

/** A kit image's control: the drop zone while empty, else the image with Replace and Remove. */
export const KitImageSlot = ({
  image,
  accept,
  specText,
  upload,
  isUploading,
  isUploadDisabled = false,
  onRemove,
}: Readonly<KitImageSlotProps>) => {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const dropZoneId = useId();

  if (!image)
    return (
      <FileDropZone
        id={dropZoneId}
        accept={accept}
        onFileSelect={upload}
        isLoading={isUploading}
        disabled={isUploadDisabled}
        primaryText={t("workspace.settings.brand_kits.editor.drop_zone_primary")}
        helpText={specText}
      />
    );

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void upload(file);
  };

  return (
    <div className="space-y-3">
      {image}
      <input ref={inputRef} type="file" accept={accept} className="hidden" onChange={handleFileChange} />
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          loading={isUploading}
          disabled={isUploadDisabled}
          onClick={() => inputRef.current?.click()}>
          {t("common.replace")}
        </Button>
        <Button type="button" size="sm" variant="destructive" onClick={onRemove}>
          {t("common.remove")}
        </Button>
      </div>
    </div>
  );
};

/**
 * A kit field's label with its description on its own line under it, the way the editor's other fields
 * (Roundness, the colors) set theirs. `id` names the label alone; the description is the field's
 * description.
 */
export const KitFieldLabel = ({
  id,
  descriptionId,
  label,
  description,
}: Readonly<{ id?: string; descriptionId?: string; label: string; description?: string }>) => (
  <div>
    <span id={id} className="block text-sm font-medium text-slate-800">
      {label}
    </span>
    {description ? (
      <p id={descriptionId} className="text-xs text-slate-500">
        {description}
      </p>
    ) : null}
  </div>
);

interface KitImageInputProps {
  label: string;
  /** What the image is and its size, under the label. */
  description: string;
  specText: string;
  imageAlt: string;
  url: string | null;
  onChange: (url: string | null) => void;
  allowedFileExtensions: TAllowedFileExtension[];
  /** Checked before uploading; the storage route has its own, larger limit. */
  maxSizeMb?: number;
  tooLargeMessage?: string;
  /** How the thumbnail is shaped: a small square for a favicon, a wide card for a link preview image. */
  shape: "square" | "wide";
  /** The kit the upload is filed under. */
  uploadTarget: TBrandKitUploadTarget;
  isStorageConfigured: boolean;
  /** Without the plan: no new image, but a stored one can still be removed. */
  isUploadDisabled: boolean;
  /** Said when this image's upload starts and ends. */
  onUploadingChange?: (isUploading: boolean) => void;
}

/** One kit image (favicon or link preview image): upload, replace or remove it. Saved with the kit. */
export const KitImageInput = ({
  label,
  description,
  specText,
  imageAlt,
  url,
  onChange,
  allowedFileExtensions,
  maxSizeMb,
  tooLargeMessage,
  shape,
  uploadTarget,
  isStorageConfigured,
  isUploadDisabled,
  onUploadingChange,
}: Readonly<KitImageInputProps>) => {
  const { t } = useTranslation();
  const labelId = useId();
  const descriptionId = useId();
  const { upload, isUploading } = useKitImageUpload({
    allowedFileExtensions,
    maxSizeMb,
    tooLargeMessage,
    uploadFailedMessage: t("workspace.settings.brand_kits.editor.image_upload_failed"),
    uploadFile: (file) => uploadBrandKitImage(file, uploadTarget),
    isStorageConfigured,
    onUploaded: onChange,
    onUploadingChange,
  });

  return (
    <fieldset aria-labelledby={labelId} aria-describedby={descriptionId} className="space-y-2">
      <KitFieldLabel id={labelId} descriptionId={descriptionId} label={label} description={description} />
      <KitImageSlot
        image={
          url ? (
            // A plain img: a kit image can be on any host (v3 and the upgrade accept any http(s) URL),
            // and next/image throws for a host outside the optimizer's allowlist.
            // eslint-disable-next-line @next/next/no-img-element -- any host, see above
            <img
              src={url}
              alt={imageAlt}
              className={cn(
                "rounded-lg border bg-white",
                shape === "square" ? "size-14 object-contain p-1" : "aspect-[1.91/1] w-56 object-cover"
              )}
            />
          ) : null
        }
        accept={getKitImageAccept(allowedFileExtensions)}
        specText={specText}
        upload={upload}
        isUploading={isUploading}
        isUploadDisabled={isUploadDisabled}
        onRemove={() => onChange(null)}
      />
    </fieldset>
  );
};
