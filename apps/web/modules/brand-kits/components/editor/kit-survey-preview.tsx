"use client";

import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import type { TLogo, TWorkspace, TWorkspaceStyling } from "@formbricks/types/workspace";
import { previewSurvey } from "@/app/lib/templates";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { ThemeStylingPreviewSurvey } from "@/modules/ui/components/theme-styling-preview-survey";
import type { TThemePreviewType } from "@/modules/ui/components/theme-styling-preview-survey/types";
import { type TBrandKitImages, getKitLinkPreview } from "../../lib/kit-images";
import type { TBrandKitLogoPlacement } from "../../types";

interface KitSurveyPreviewProps {
  /** The sample survey's name: the kit's draft name. */
  surveyName: string;
  styling: TWorkspaceStyling;
  logo: TLogo | null;
  logoPlacement: TBrandKitLogoPlacement;
  /** The unsaved images, so a new upload shows at once. */
  images: TBrandKitImages;
  previewWorkspace: TWorkspace;
  appearance: TStylingAppearance;
  onAppearanceChange: (appearance: TStylingAppearance) => void;
  customCss: ComponentProps<typeof ThemeStylingPreviewSurvey>["customCss"];
  previewType: TThemePreviewType;
  setPreviewType: (previewType: TThemePreviewType) => void;
  publicDomain: string;
  isRemoveBrandingAllowed: boolean;
}

/**
 * The Survey and Settings tabs' right-hand column: a sample survey in the unsaved kit look, as a link
 * survey, an app survey, or what a link survey on this kit shows in the browser tab and when shared.
 */
export const KitSurveyPreview = ({
  surveyName,
  styling,
  logo,
  logoPlacement,
  images,
  previewWorkspace,
  appearance,
  onAppearanceChange,
  customCss,
  previewType,
  setPreviewType,
  publicDomain,
  isRemoveBrandingAllowed,
}: Readonly<KitSurveyPreviewProps>) => {
  const { t } = useTranslation();
  const sampleSurvey = previewSurvey(surveyName, t);
  const { faviconUrl, imageUrl, domain } = getKitLinkPreview({
    images,
    isRemoveBrandingAllowed,
    publicDomain,
  });

  return (
    <ThemeStylingPreviewSurvey
      fillContainer
      survey={sampleSurvey}
      browserTab={{ title: sampleSurvey.name, faviconUrl }}
      linkPreview={{
        card: {
          shareCard: { imageUrl },
          // A kit has no survey title: the share card says where one goes. The sample survey keeps its
          // name, which the other previews show.
          fallback: {
            title: t("workspace.settings.brand_kits.editor.link_preview_sample_title"),
            description: t("workspace.settings.brand_kits.editor.link_preview_sample_description"),
          },
          brandColor: styling.brandColor?.light ?? undefined,
          domain,
          faviconUrl,
        },
        onSelect: () => setPreviewType("linkPreview"),
      }}
      workspace={{ ...previewWorkspace, styling, logo }}
      appearance={appearance}
      onAppearanceChange={onAppearanceChange}
      customCss={customCss}
      logoPlacement={logoPlacement}
      previewType={previewType}
      setPreviewType={setPreviewType}
      publicDomain={publicDomain}
    />
  );
};
