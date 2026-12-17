"use client";

import Image from "next/image";
import { type Dispatch, type SetStateAction, useId } from "react";
import { useTranslation } from "react-i18next";
import type { TAllowedFileExtension } from "@formbricks/types/storage";
import type { TLogo } from "@formbricks/types/workspace";
import { isExternalImageSrc } from "@/lib/image-hosts";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { ColorPicker } from "@/modules/ui/components/color-picker";
import {
  KitFieldLabel,
  KitImageSlot,
  type TKitImageUploadFile,
  getKitImageAccept,
  useKitImageUpload,
} from "./kit-image-input";

const DEFAULT_LOGO_BG_COLOR = "#f8f8f8";
const LOGO_EXTENSIONS: TAllowedFileExtension[] = ["png", "jpeg", "jpg", "webp"];

interface KitLogoFieldProps {
  logo: TLogo | null;
  /** Takes an updater too: an upload applies its URL to the logo as it is when the upload finishes. */
  onChange: Dispatch<SetStateAction<TLogo | null>>;
  /** Where the upload is filed: under the kit, or in the workspace for a survey's own logo. */
  uploadFile: TKitImageUploadFile;
  isStorageConfigured: boolean;
  /** Said after the label, e.g. that a survey's logo is for that survey only. */
  hint?: string;
  /** Said when the logo's upload starts and ends. */
  onUploadingChange?: (isUploading: boolean) => void;
  /**
   * Without its own "Logo" label, for a caller whose label names the field (an `OverridableField` group).
   * Defaults to true.
   */
  showLabel?: boolean;
  /** Offer a background color behind the logo. Off where the logo is stored without one (an email logo). */
  showBackgroundColor?: boolean;
}

/** The kit's logo, or a survey's own: upload, replace or remove it, and an optional background color behind it. Saved with the kit. */
export const KitLogoField = ({
  logo,
  onChange,
  uploadFile,
  isStorageConfigured,
  hint,
  onUploadingChange,
  showLabel = true,
  showBackgroundColor = true,
}: Readonly<KitLogoFieldProps>) => {
  const { t } = useTranslation();
  const labelId = useId();
  const bgSwitchId = useId();
  const { upload, isUploading } = useKitImageUpload({
    allowedFileExtensions: LOGO_EXTENSIONS,
    uploadFailedMessage: t("workspace.look.logo_upload_failed"),
    uploadFile,
    isStorageConfigured,
    // The current logo, not the one captured at upload start: a background picked meanwhile stays.
    onUploaded: (url) => onChange((current) => ({ ...current, url })),
    onUploadingChange,
  });

  const slot = (
    <div className="space-y-3">
      <KitImageSlot
        image={
          logo?.url ? (
            <Image
              src={logo.url}
              alt={t("workspace.surveys.edit.company_logo")}
              width={224}
              height={64}
              unoptimized={isExternalImageSrc(logo.url)}
              className="h-16 w-auto max-w-56 rounded-lg border object-contain p-1"
              style={logo.bgColor ? { backgroundColor: logo.bgColor } : undefined}
            />
          ) : null
        }
        accept={getKitImageAccept(LOGO_EXTENSIONS)}
        specText={t("workspace.settings.brand_kits.editor.logo_spec")}
        upload={upload}
        isUploading={isUploading}
        onRemove={() => onChange(null)}
      />
      {showBackgroundColor && logo?.url && (
        <AdvancedOptionToggle
          htmlId={bgSwitchId}
          isChecked={Boolean(logo.bgColor)}
          onToggle={(checked) => onChange({ ...logo, bgColor: checked ? DEFAULT_LOGO_BG_COLOR : undefined })}
          title={t("workspace.look.add_background_color")}
          description={t("workspace.look.add_background_color_description")}
          customContainerClass="p-0"
          childrenContainerClass="overflow-visible bg-transparent">
          <ColorPicker
            color={logo.bgColor ?? DEFAULT_LOGO_BG_COLOR}
            onChange={(bgColor) => onChange({ ...logo, bgColor })}
          />
        </AdvancedOptionToggle>
      )}
    </div>
  );

  if (!showLabel) return slot;
  return (
    <fieldset aria-labelledby={labelId} className="space-y-1.5">
      <KitFieldLabel id={labelId} label={t("common.logo")} description={hint} />
      {slot}
    </fieldset>
  );
};
