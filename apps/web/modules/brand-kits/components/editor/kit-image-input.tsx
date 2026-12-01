"use client";

import { ImageUpIcon, TrashIcon } from "lucide-react";
import Image from "next/image";
import { type ChangeEvent, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TAllowedFileExtension } from "@formbricks/types/storage";
import { cn } from "@/lib/cn";
import { isExternalImageSrc } from "@/lib/image-hosts";
import { showFileUploadErrorToast } from "@/modules/storage/file-upload-error";
import { Button } from "@/modules/ui/components/button";
import { showStorageNotConfiguredToast } from "@/modules/ui/components/storage-not-configured-toast/lib/utils";
import { type TBrandKitUploadTarget, uploadBrandKitImage } from "../../lib/api-client";

const MIME_BY_EXTENSION: Partial<Record<TAllowedFileExtension, string>> = {
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  webp: "image/webp",
  ico: "image/x-icon,image/vnd.microsoft.icon",
};

interface KitImageInputProps {
  label: string;
  hint: string;
  emptyText: string;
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
}

/** One kit image (favicon or link preview image): upload, replace or remove it. Saved with the kit. */
export const KitImageInput = ({
  label,
  hint,
  emptyText,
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
}: Readonly<KitImageInputProps>) => {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!isStorageConfigured) {
      showStorageNotConfiguredToast();
      return;
    }
    if (maxSizeMb !== undefined && file.size > maxSizeMb * 1_000_000) {
      toast.error(tooLargeMessage ?? t("common.something_went_wrong"));
      return;
    }
    setIsUploading(true);
    try {
      const result = await uploadBrandKitImage(file, uploadTarget);
      if (result.error) {
        showFileUploadErrorToast(result.error, t);
        return;
      }
      onChange(result.url);
    } catch {
      toast.error(t("workspace.settings.brand_kits.editor.image_upload_failed"));
    } finally {
      setIsUploading(false);
    }
  };

  const accept = [...new Set(allowedFileExtensions.map((extension) => MIME_BY_EXTENSION[extension]))]
    .filter(Boolean)
    .join(",");

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-slate-700">{label}</legend>
      <p className="text-xs text-slate-500">{hint}</p>
      <div className="flex items-center gap-3">
        {url ? (
          <Image
            src={url}
            alt={imageAlt}
            width={shape === "square" ? 40 : 192}
            height={shape === "square" ? 40 : 100}
            unoptimized={isExternalImageSrc(url)}
            className={cn(
              "rounded-md border border-slate-200 bg-white object-contain",
              shape === "square" ? "size-10 p-1" : "aspect-[1.91/1] w-48 object-cover"
            )}
          />
        ) : (
          <span className="text-sm text-slate-500">{emptyText}</span>
        )}
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(event) => void handleFileChange(event)}
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          loading={isUploading}
          disabled={isUploadDisabled}
          onClick={() => inputRef.current?.click()}>
          <ImageUpIcon aria-hidden="true" />
          {url ? t("common.replace") : t("common.upload")}
        </Button>
        {url && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>
            <TrashIcon aria-hidden="true" />
            {t("common.remove")}
          </Button>
        )}
      </div>
    </fieldset>
  );
};
