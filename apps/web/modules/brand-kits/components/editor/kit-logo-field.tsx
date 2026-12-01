"use client";

import { ImageUpIcon, TrashIcon } from "lucide-react";
import Image from "next/image";
import { type ChangeEvent, type Dispatch, type SetStateAction, useId, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TLogo } from "@formbricks/types/workspace";
import { showFileUploadErrorToast } from "@/modules/storage/file-upload-error";
import { Button } from "@/modules/ui/components/button";
import { ColorPicker } from "@/modules/ui/components/color-picker";
import { Label } from "@/modules/ui/components/label";
import { showStorageNotConfiguredToast } from "@/modules/ui/components/storage-not-configured-toast/lib/utils";
import { Switch } from "@/modules/ui/components/switch";
import { type TBrandKitUploadTarget, uploadBrandKitImage } from "../../lib/api-client";

const DEFAULT_LOGO_BG_COLOR = "#f8f8f8";

interface KitLogoFieldProps {
  logo: TLogo | null;
  /** Takes an updater too: an upload applies its URL to the logo as it is when the upload finishes. */
  onChange: Dispatch<SetStateAction<TLogo | null>>;
  /** The kit the upload is filed under. */
  uploadTarget: TBrandKitUploadTarget;
  isStorageConfigured: boolean;
}

/** The kit's logo: upload, replace or remove it, and an optional background color behind it. Saved with the kit. */
export const KitLogoField = ({
  logo,
  onChange,
  uploadTarget,
  isStorageConfigured,
}: Readonly<KitLogoFieldProps>) => {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const bgSwitchId = useId();
  const [isUploading, setIsUploading] = useState(false);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!isStorageConfigured) {
      showStorageNotConfiguredToast();
      return;
    }
    setIsUploading(true);
    try {
      const result = await uploadBrandKitImage(file, uploadTarget);
      if (result.error) {
        showFileUploadErrorToast(result.error, t);
        return;
      }
      // The current logo, not the one captured at upload start: a background picked meanwhile stays.
      onChange((current) => ({ ...current, url: result.url }));
    } catch {
      toast.error(t("workspace.look.logo_upload_failed"));
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium text-slate-700">{t("common.logo")}</p>
      <div className="flex items-center gap-3">
        {logo?.url ? (
          <Image
            src={logo.url}
            alt={t("workspace.surveys.edit.company_logo")}
            width={160}
            height={48}
            className="h-12 w-auto max-w-40 rounded-md border border-slate-200 object-contain p-1"
            style={logo.bgColor ? { backgroundColor: logo.bgColor } : undefined}
          />
        ) : (
          <span className="text-sm text-slate-500">{t("workspace.settings.brand_kits.editor.no_logo")}</span>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(event) => void handleFileChange(event)}
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          loading={isUploading}
          onClick={() => inputRef.current?.click()}>
          <ImageUpIcon aria-hidden="true" />
          {logo?.url ? t("common.replace") : t("common.upload")}
        </Button>
        {logo?.url && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>
            <TrashIcon aria-hidden="true" />
            {t("common.remove")}
          </Button>
        )}
      </div>
      {logo?.url && (
        <div className="flex flex-wrap items-center gap-3">
          <Switch
            id={bgSwitchId}
            checked={Boolean(logo.bgColor)}
            onCheckedChange={(checked) =>
              onChange({ ...logo, bgColor: checked ? DEFAULT_LOGO_BG_COLOR : undefined })
            }
          />
          <Label htmlFor={bgSwitchId} className="font-normal">
            {t("workspace.look.add_background_color")}
          </Label>
          {logo.bgColor && (
            <ColorPicker color={logo.bgColor} onChange={(bgColor) => onChange({ ...logo, bgColor })} />
          )}
        </div>
      )}
    </div>
  );
};
