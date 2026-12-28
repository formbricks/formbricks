"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TCreativeCustomCss, TPopupStyle, TPopupView } from "@formbricks/creatives";
import { resolveSurveyLanguage } from "@formbricks/i18n-utils/survey-language-match";
import type { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import {
  useBrandKitPreviewCss,
  useWorkspaceBrandKits,
} from "@/modules/brand-kits/hooks/use-workspace-brand-kits";
import type { TBrandKitOption } from "@/modules/brand-kits/lib/kit-look";
import { popupPreviewSurveyQuery } from "../../../lib/destination-survey-api";
import type { TCreativeEditorForm } from "../../../lib/editor-form";
import { getPopupHeldSurveyId } from "../../../lib/popup";
import { getPopupLook } from "../../../lib/popup-look";
import { toPopupPreviewView } from "../../../lib/preview-view";

/** What the Pop-up preview mounts: the drawn Pop-up and, with a Survey item, the survey to put in its slot. */
export type TPopupPreview = Readonly<{
  view: TPopupView;
  /** The held survey as the renderer takes it, `null` without a Survey item or until it loads. */
  survey: TJsWorkspaceStateSurvey | null;
  /** The survey's language for a visitor in the Pop-up's default language; `default` without a match. */
  surveyLanguageCode: string;
  isBrandingEnabled: boolean;
}>;

/**
 * The language the held survey opens in beside the Pop-up drawn in `language`, matched as the website
 * matches a visitor's language (`chooseSurveyLanguage`). A visitor the survey has no language for skips
 * the Pop-up on the site; the preview shows the survey's default instead, so there is something to see.
 */
const getSurveyLanguageCode = (survey: TJsWorkspaceStateSurvey | undefined, language: string): string => {
  const languages = survey?.languages ?? [];
  if (languages.length <= 1) return "default";
  return (
    resolveSurveyLanguage({
      languages,
      explicitLanguage: language,
      autoSelectLanguage: false,
      unmatchedExplicitLanguage: "skip",
    }) ?? "default"
  );
};

export type TPopupEditorLook = Readonly<{
  /** The workspace's kits for the picker, `undefined` while they load. */
  kits: TBrandKitOption[] | undefined;
  /** The computed look: what the Styling tab's fields left to the kit show. */
  style: TPopupStyle;
  /** The same Pop-up without custom styles: what "From the brand kit" means for it. */
  kitStyle: TPopupStyle;
  /** `null` until the workspace's kits are known, so the preview never shows it in a kit it doesn't wear. */
  preview: TPopupPreview | null;
}>;

/**
 * A Pop-up's look in the editor (`null` for the other types): its own brand kit's (ADR 0109), read from the
 * workspace's kits as the picker shows them, computed with `getPopupLook` as the website payload is, and the
 * preview that draws it with the survey it holds.
 */
export const usePopupEditorLook = ({
  workspaceId,
  creativeId,
  form,
  previewCss,
  defaultKitStyling,
  isBrandingEnabled,
}: Readonly<{
  workspaceId: string;
  creativeId: string;
  form: TCreativeEditorForm;
  /** The Pop-up's own CSS as the validation endpoint compiled it. */
  previewCss: TCreativeCustomCss | null;
  defaultKitStyling: TWorkspaceStyling;
  isBrandingEnabled: boolean;
}>): TPopupEditorLook | null => {
  const { t } = useTranslation();
  const { content, styling } = form;
  const isPopup = content.type === "popup" && styling.type === "popup";
  const brandKitId = styling.type === "popup" ? (styling.brandKitId ?? "") : "";
  const { data: kits } = useWorkspaceBrandKits({ workspaceId, enabled: isPopup });
  const kit = kits?.find(({ id }) => id === brandKitId);
  const heldSurveyId = content.type === "popup" ? getPopupHeldSurveyId(content) : null;
  // The kit's CSS reaches the survey inside, as on the site; never the Pop-up's own frame (ADR 0014).
  const { data: kitCss } = useBrandKitPreviewCss({
    workspaceId,
    brandKitId,
    enabled: isPopup && brandKitId !== "" && heldSurveyId !== null,
  });
  const { data: survey } = useQuery({
    ...popupPreviewSurveyQuery(heldSurveyId ?? ""),
    enabled: isPopup && heldSurveyId !== null,
  });

  if (content.type !== "popup" || styling.type !== "popup") return null;
  const kitStyling = kit?.styling ?? defaultKitStyling;
  const { style, surveyStyling } = getPopupLook({
    styling,
    kitStyling,
    sections: content.sections,
    customCss: previewCss,
    // The site paints the kit logo's background behind "Brand kit logo" Images (`popup-delivery.ts`).
    logoBackground: kit?.logo?.bgColor,
  });
  const kitStyle = getPopupLook({
    styling: { ...styling, theme: { ...styling.theme, customStyles: false } },
    kitStyling,
    sections: content.sections,
    logoBackground: kit?.logo?.bgColor,
  }).style;

  return {
    kits,
    style,
    kitStyle,
    // A kit the list doesn't hold falls back to the Workspace default kit's look, as the website payload does.
    preview: kits
      ? {
          view: toPopupPreviewView({
            id: creativeId,
            content,
            styling,
            language: form.languages.defaultLanguage,
            style,
            surveyLook: { styling: surveyStyling, customCss: kitCss?.compiled ?? null },
            closeLabel: t("common.close"),
            logoUrl: kit?.logo?.url ?? null,
          }),
          survey: heldSurveyId ? (survey ?? null) : null,
          surveyLanguageCode: getSurveyLanguageCode(survey, form.languages.defaultLanguage),
          isBrandingEnabled,
        }
      : null,
  };
};
