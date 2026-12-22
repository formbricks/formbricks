import { getPopupImageWidth, popupContentFillsSection } from "@formbricks/creatives";
import type { TCreativeEditorForm } from "./editor-form";
import { POPUP_PADDING } from "./style";

/**
 * The width a Pop-up's Image is drawn at on desktop, in px, from the editor form (`null` for an Image
 * not in it): the renderer's own layout (`getPopupImageWidth`) with the padding the custom styles set and
 * the frame's corner radius. `frameRadius` is that radius as the look resolved it (`style.frame.borderRadius`
 * from `getPopupStyle`, the kit's roundness unless the custom styles set one); without it, only a custom
 * radius counts.
 */
export const getPopupImageDrawnWidth = (
  form: TCreativeEditorForm,
  itemId: string,
  frameRadius?: number
): number | null => {
  if (form.styling.type !== "popup" || form.content.type !== "popup") return null;
  const { width, theme } = form.styling;
  const custom = theme.customStyles ? theme : null;
  for (const section of form.content.sections) {
    const item = section.items.find(({ id }) => id === itemId);
    if (item?.type !== "image") continue;
    return getPopupImageWidth({
      width,
      padding: custom?.padding.desktop ?? POPUP_PADDING.desktop,
      borderRadius: frameRadius ?? custom?.borderRadius ?? 0,
      contentFills: popupContentFillsSection(section),
      contentBackground: section.contentBackground !== null,
      imageWidth: item.width,
    });
  }
  return null;
};
