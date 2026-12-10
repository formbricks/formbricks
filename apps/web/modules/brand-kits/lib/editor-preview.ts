import type { TSurveyType } from "@formbricks/types/surveys/types";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import type { TThemePreviewType } from "@/modules/ui/components/theme-styling-preview-survey/types";

/**
 * The kit editor's preview after the Light / Dark switch: only app surveys render dark, so Dark moves a
 * link survey preview to the app survey. The link preview has no dark version and stays as it is (ENG-7400).
 */
export const getPreviewTypeAfterAppearanceChange = (
  current: TThemePreviewType,
  appearance: TStylingAppearance
): TThemePreviewType => (appearance === "dark" && current === "link" ? "app" : current);

/** The survey type the styling panels edit for: the link preview shows a link, so link survey settings. */
export const getStylingSurveyType = (previewType: TThemePreviewType): TSurveyType =>
  previewType === "linkPreview" ? "link" : previewType;
