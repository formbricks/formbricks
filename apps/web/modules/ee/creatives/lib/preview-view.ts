import type {
  TCreativeDestination,
  TCreativeStyle,
  TCreativeView,
  TPopupItemView,
  TPopupStyle,
  TPopupView,
} from "@formbricks/creatives";
import type { TSurveyRendererLook } from "@formbricks/types/formbricks-surveys";
import type { TCreativeEditorForm, TPopupForm } from "./editor-form";
import { type TPopupItem, getPopupClosesOnClickOutside, getPopupHeldSurveyId, popupHasButton } from "./popup";
import { readPopupRichText, readPopupText } from "./popup-editor";
import type { TPopupStylingForm } from "./styling-form";

/**
 * `render` never reads a view's Destination: on a site the SDK resolves a click itself
 * (`resolveClick`). The editor preview handles the click on its own and describes what the form picked,
 * so a creative with something to open carries this stand-in instead of a half-filled Destination.
 */
const PREVIEW_DESTINATION: TCreativeDestination = { type: "link", url: "about:blank" };

/** The words a banner shows visitors that its author doesn't write (`workspace.creatives.visitor_*`). */
export type TPreviewVisitorLabels = Readonly<{ siteNotice: string; dismiss: string }>;

/**
 * What the editor preview hands to `@formbricks/creatives`' `render`: the unsaved form, with
 * the look `getCreativeStyle` computed from it, in the shape `resolve` builds for a visitor. Texts are the
 * default language's, as the form edits them; the visitor words come translated from the editor, as the
 * payload's `labels` do for a visitor. A Pop-up is drawn by `renderPopup` from `toPopupPreviewView`
 * instead (`null` here).
 */
export const toPreviewView = (
  id: string,
  form: TCreativeEditorForm,
  style: TCreativeStyle,
  labels: TPreviewVisitorLabels
): TCreativeView | null => {
  const { content, styling } = form;
  if (content.type === "popup") return null;

  if (content.type === "feedbackButton" && styling.type === "feedbackButton") {
    return {
      id,
      type: "feedbackButton",
      label: content.label,
      icon: content.icon,
      position: styling.position,
      style,
      destination: PREVIEW_DESTINATION,
    };
  }
  if (content.type === "banner" && styling.type === "banner") {
    return {
      id,
      type: "banner",
      message: content.message,
      buttonLabel: content.hasButton ? content.buttonLabel : null,
      dismissible: content.dismissible,
      accessibleName: content.accessibleName.trim() || labels.siteNotice,
      dismissLabel: labels.dismiss,
      position: styling.position,
      style,
      destination: content.hasButton ? PREVIEW_DESTINATION : null,
    };
  }
  throw new Error(`A ${content.type} creative can't take ${styling.type} styling.`);
};

/**
 * One content item as the preview draws it, in the default language. An Image shows the kit's logo or its
 * upload, and nothing while it has neither, as on a site (`popup-delivery.ts` leaves it out).
 */
const toPopupItemView = (item: TPopupItem, language: string, logoUrl: string | null): TPopupItemView[] => {
  const { type } = item;
  switch (type) {
    case "image": {
      const isLogo = item.source === "brandKitLogo";
      const url = isLogo ? logoUrl : item.url;
      const alt = readPopupText(item.alt, language);
      return url
        ? [{ id: item.id, type: "image", url, width: item.width, alt, ...(isLogo ? { logo: true } : {}) }]
        : [];
    }
    case "headline":
      return [{ id: item.id, type: "headline", text: readPopupText(item.text, language) }];
    case "text":
      return [{ id: item.id, type: "text", runs: readPopupRichText(item.text, language) }];
    case "survey":
      return [{ id: item.id, type: "survey" }];
    case "button":
      return [{ id: item.id, type: "button", label: readPopupText(item.label, language) }];
  }
  throw new Error("Unhandled Pop-up item type", { cause: type satisfies never });
};

/**
 * What the editor preview hands to `renderPopup`: the unsaved Pop-up in its default language, with the look
 * `getPopupLook` computed from it (the one the website gets) and the look its survey is drawn in. The X's
 * name comes translated from the editor, as the payload's `labels` do for a visitor.
 */
export const toPopupPreviewView = ({
  id,
  content,
  styling,
  language,
  style,
  surveyLook,
  closeLabel,
  logoUrl,
}: Readonly<{
  id: string;
  content: TPopupForm;
  styling: TPopupStylingForm;
  language: string;
  style: TPopupStyle;
  surveyLook: TSurveyRendererLook;
  closeLabel: string;
  /** The Pop-up kit's logo, `null` when it has none. */
  logoUrl: string | null;
}>): TPopupView => {
  const heldSurveyId = getPopupHeldSurveyId(content);
  return {
    id,
    type: "popup",
    language,
    sections: content.sections.map(({ items, ...section }) => ({
      ...section,
      items: items.flatMap((item) => toPopupItemView(item, language, logoUrl)),
    })),
    accessibleName: readPopupText(content.accessibleName, language).trim() || null,
    closeLabel,
    style,
    closeOnClickOutside: getPopupClosesOnClickOutside(styling),
    survey: heldSurveyId ? { surveyId: heldSurveyId, look: surveyLook } : null,
    destination: popupHasButton(content) ? PREVIEW_DESTINATION : null,
  };
};
