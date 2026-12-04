"use client";

import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { UpgradePrompt } from "@/modules/ui/components/upgrade-prompt";
import type { TBrandKitUploadTarget } from "../../lib/api-client";
import { BRAND_KIT_FAVICON_MAX_SIZE_MB, type TBrandKitImages } from "../../lib/kit-images";
import { KitImageInput } from "./kit-image-input";

export interface KitImagesFieldProps {
  images: TBrandKitImages;
  /** One image's change; applied to the current images, so an upload finishing late can't undo another. */
  onChange: (change: Partial<TBrandKitImages>) => void;
  /** The kit the uploads are filed under. */
  uploadTarget: TBrandKitUploadTarget;
  isStorageConfigured: boolean;
  /** `getRemoveBrandingPermission`: `hide-branding` on Cloud, the licence self-hosted. */
  isRemoveBrandingAllowed: boolean;
  isFormbricksCloud: boolean;
  /** Billing on Cloud, the licence request form self-hosted. */
  upgradeHref: string;
  /** Said when an upload of the kit starts or ends, under a key per field (`logo`, `favicon`, ...). */
  onUploadingChange?: (key: string, isUploading: boolean) => void;
}

/**
 * The kit's favicon and link preview image (ENG-7667), in the Logo and images panel. Both follow
 * remove-branding: without it the fields are locked behind an upgrade prompt, and a stored image is kept
 * (and can be removed) but link surveys don't show it. Renders one section per field (and the upgrade
 * prompt), for the panel's divided list.
 */
export const KitImagesField = ({
  images,
  onChange,
  uploadTarget,
  isStorageConfigured,
  isRemoveBrandingAllowed,
  isFormbricksCloud,
  upgradeHref,
  onUploadingChange,
}: Readonly<KitImagesFieldProps>) => {
  const { t } = useTranslation();
  const hasStoredImage = images.faviconUrl !== null || images.linkPreviewImageUrl !== null;
  const shared = {
    uploadTarget,
    isStorageConfigured,
    isUploadDisabled: !isRemoveBrandingAllowed,
  };

  const fields = (
    <>
      <KitImageInput
        {...shared}
        label={t("workspace.settings.brand_kits.editor.favicon")}
        description={t("workspace.settings.brand_kits.editor.favicon_description")}
        specText={t("workspace.settings.brand_kits.editor.favicon_spec")}
        imageAlt={t("workspace.settings.brand_kits.editor.favicon")}
        url={images.faviconUrl}
        onChange={(faviconUrl) => onChange({ faviconUrl })}
        onUploadingChange={(isUploading) => onUploadingChange?.("favicon", isUploading)}
        allowedFileExtensions={["png", "jpeg", "jpg", "ico", "webp"]}
        maxSizeMb={BRAND_KIT_FAVICON_MAX_SIZE_MB}
        tooLargeMessage={t("workspace.settings.brand_kits.editor.favicon_too_large")}
        shape="square"
      />
      <KitImageInput
        {...shared}
        label={t("workspace.settings.brand_kits.editor.link_preview_image")}
        description={t("workspace.settings.brand_kits.editor.link_preview_image_description")}
        specText={t("workspace.settings.brand_kits.editor.link_preview_image_spec")}
        imageAlt={t("workspace.settings.brand_kits.editor.link_preview_image")}
        url={images.linkPreviewImageUrl}
        onChange={(linkPreviewImageUrl) => onChange({ linkPreviewImageUrl })}
        onUploadingChange={(isUploading) => onUploadingChange?.("linkPreview", isUploading)}
        allowedFileExtensions={["png", "jpeg", "jpg", "webp"]}
        shape="wide"
      />
    </>
  );

  if (isRemoveBrandingAllowed) return fields;

  return (
    <>
      <div className="space-y-4">
        <UpgradePrompt
          title={t("workspace.settings.brand_kits.editor.images_upgrade_title")}
          description={t("workspace.settings.brand_kits.editor.images_upgrade_description")}
          feature="brand_kit_images"
          buttons={[
            {
              text: isFormbricksCloud ? t("common.upgrade_plan") : t("common.request_trial_license"),
              href: upgradeHref,
            },
            { text: t("common.learn_more"), href: upgradeHref },
          ]}
        />
        {hasStoredImage && (
          <Alert variant="info" alertRole="status">
            <AlertDescription>
              {t("workspace.settings.brand_kits.editor.images_kept_ignored")}
            </AlertDescription>
          </Alert>
        )}
      </div>
      {hasStoredImage && fields}
    </>
  );
};
