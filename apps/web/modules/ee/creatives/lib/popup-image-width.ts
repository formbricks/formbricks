import { getPopupImageWidth } from "@formbricks/creatives";
import type { TCreativeEditorForm } from "./editor-form";
import { POPUP_PADDING } from "./style";

/**
 * The width a Pop-up's Image is drawn at on desktop, in px, from the editor form (`null` for an Image
 * not in it): the renderer's own layout (`getPopupImageWidth`) with the padding and corner radius the
 * custom styles set. The kit's roundness is left out: no kit radius reaches the size where content keeps
 * out of the corners.
 */
export const getPopupImageDrawnWidth = (form: TCreativeEditorForm, itemId: string): number | null => {
  if (form.styling.type !== "popup" || form.content.type !== "popup") return null;
  const { width, theme } = form.styling;
  const custom = theme.customStyles ? theme : null;
  for (const section of form.content.sections) {
    const item = section.items.find(({ id }) => id === itemId);
    if (item?.type !== "image") continue;
    return getPopupImageWidth({
      width,
      padding: custom?.padding.desktop ?? POPUP_PADDING.desktop,
      borderRadius: custom?.borderRadius ?? 0,
      contentPosition: section.contentPosition,
      contentBackground: section.contentBackground !== null,
      imageWidth: item.width,
    });
  }
  return null;
};
