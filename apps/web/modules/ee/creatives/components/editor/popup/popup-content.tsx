"use client";

import { createId } from "@paralleldrive/cuid2";
import {
  ClipboardListIcon,
  HeadingIcon,
  ImageIcon,
  type LucideIcon,
  MousePointerClickIcon,
  SpeechIcon,
  TypeIcon,
} from "lucide-react";
import { type Dispatch, type SetStateAction, useId } from "react";
import { useTranslation } from "react-i18next";
import { ContentList, type TContentListItemType } from "@/modules/ui/components/content-list";
import { FieldError, getFieldErrorAria } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import type { TCreativeEditorForm, TPopupForm } from "../../../lib/editor-form";
import {
  type TPopupItemSummary,
  type TPopupSectionSummary,
  getPopupItemSummary,
  getPopupSectionSummary,
} from "../../../lib/panel-summaries";
import {
  type TPopupItem,
  type TPopupItemType,
  type TPopupSection,
  getPopupHeldSurveyId,
} from "../../../lib/popup";
import {
  type TPopupAddContentBlock,
  createPopupItem,
  createPopupSection,
  getPopupAddContentBlock,
  getPopupErrorRowIds,
  patchPopupItem,
  patchPopupSection,
  readPopupText,
  showsPopupAccessibleName,
  withPopupText,
} from "../../../lib/popup-editor";
import {
  POPUP_MAX_ITEMS_PER_SECTION,
  POPUP_MAX_PLAIN_TEXT_LENGTH,
  POPUP_MAX_SECTIONS,
} from "../../../lib/popup-limits";
import type { TPublishIssue } from "../../../lib/publish-check";
import { EditorPanel } from "../editor-primitives";
import type { TSurveyPickerContext } from "../on-click-fields";
import { PopupItemSettings } from "./popup-item-settings";
import { PopupSectionSettings } from "./popup-section-settings";
import { PopupTextLimit, showsPopupTextLimit } from "./popup-text-limit";

type TSetForm = Dispatch<SetStateAction<TCreativeEditorForm>>;

/** What a Pop-up's Content tab needs beyond the form, passed down from the editor. */
export type TPopupContentContext = Readonly<{
  isStorageConfigured: boolean;
  /** The Pop-up's brand kit logo: `undefined` while unknown, `null` when the kit has none. */
  brandKitLogoUrl: string | null | undefined;
  /** The survey the stored Pop-up holds, which stays selectable in its picker whatever it became. */
  storedHeldSurveyId: string | null;
  /** The frame's corner radius as the look resolved it, kit fallback included; unknown until the look loads. */
  frameRadius?: number;
}>;

const ITEM_ICONS: Record<TPopupItemType, LucideIcon> = {
  image: ImageIcon,
  headline: HeadingIcon,
  text: TypeIcon,
  survey: ClipboardListIcon,
  button: MousePointerClickIcon,
};

const ITEM_TYPES: readonly TPopupItemType[] = ["image", "headline", "text", "survey", "button"];

const LIMITS = { maxSections: POPUP_MAX_SECTIONS, maxItemsPerSection: POPUP_MAX_ITEMS_PER_SECTION };

const replaceItem = (sections: readonly TPopupSection[], next: TPopupItem): TPopupSection[] =>
  sections.map((section) => ({
    ...section,
    items: section.items.map((item) => (item.id === next.id ? next : item)),
  }));

const replaceSection = (sections: readonly TPopupSection[], next: TPopupSection): TPopupSection[] =>
  sections.map((section) => (section.id === next.id ? next : section));

/**
 * A Pop-up's Content tab: its Sections and content items in the ContentList, then the name screen readers
 * announce while it has no Headline.
 */
export const PopupContent = ({
  form,
  content,
  setForm,
  surveyPicker,
  issues,
  context,
}: Readonly<{
  form: TCreativeEditorForm;
  content: TPopupForm;
  setForm: TSetForm;
  surveyPicker: TSurveyPickerContext;
  issues: TPublishIssue[];
  context: TPopupContentContext;
}>) => {
  const { t } = useTranslation();
  const ids = useId();
  const language = form.languages.defaultLanguage;

  const updatePopup = (update: (popup: TPopupForm) => TPopupForm) =>
    setForm((current) =>
      current.content.type === "popup" ? { ...current, content: update(current.content) } : current
    );
  const setSections = (sections: TPopupSection[]) => updatePopup((popup) => ({ ...popup, sections }));
  // Applied to the form as it is when they run, not as it was drawn: an upload finishes after edits made
  // while it ran, and must change only its own field.
  const updateSections = (update: (sections: TPopupSection[]) => TPopupSection[]) =>
    updatePopup((popup) => ({ ...popup, sections: update(popup.sections) }));

  const itemLabels: Record<TPopupItemType, string> = {
    image: t("workspace.creatives.popup.item_image"),
    headline: t("workspace.creatives.popup.item_headline"),
    text: t("workspace.creatives.popup.item_text"),
    survey: t("workspace.creatives.popup.item_survey"),
    button: t("workspace.creatives.popup.item_button"),
  };
  const itemHelp: Record<TPopupItemType, string> = {
    image: t("workspace.creatives.popup.item_image_help"),
    headline: t("workspace.creatives.popup.item_headline_help"),
    text: t("workspace.creatives.popup.item_text_help"),
    survey: t("workspace.creatives.popup.item_survey_help"),
    button: t("workspace.creatives.popup.item_button_help"),
  };
  const blockReasons: Record<TPopupAddContentBlock, string> = {
    survey_or_button: t("workspace.creatives.popup.add_survey_or_button"),
    one_survey: t("workspace.creatives.popup.add_one_survey"),
    one_button: t("workspace.creatives.popup.add_one_button"),
  };
  const buttonLabel = t("workspace.creatives.editor.default_button_label");

  const itemTypes = ITEM_TYPES.map((type): TContentListItemType<TPopupItem> => {
    const block = getPopupAddContentBlock(content, type);
    return {
      type,
      icon: ITEM_ICONS[type],
      label: itemLabels[type],
      help: itemHelp[type],
      once: type === "survey" || type === "button",
      ...(block && { disabledReason: blockReasons[block] }),
      create: () => createPopupItem(type, { id: createId(), language, buttonLabel }),
    };
  });

  const surveyName = (surveyId: string) => surveyPicker.getKnownSurvey(surveyId)?.name ?? null;

  const toItemSummary = (summary: TPopupItemSummary): string => {
    const { kind } = summary;
    switch (kind) {
      case "brandKitLogo":
        return t("workspace.creatives.popup.summary_brand_kit_logo");
      case "upload":
        return summary.fileName ?? t("workspace.creatives.popup.summary_no_image");
      case "text":
        return summary.text || t("workspace.creatives.popup.summary_empty_text");
      case "survey":
        return summary.name ?? t("workspace.creatives.popup.summary_no_survey");
      case "button": {
        const label = summary.label || t("workspace.creatives.popup.summary_no_label");
        const { target } = summary;
        if (target.kind === "survey") {
          return t("workspace.creatives.popup.summary_button_opens", {
            label,
            target: target.name ?? t("workspace.creatives.popup.summary_a_survey"),
          });
        }
        if (target.kind === "link") {
          return t("workspace.creatives.popup.summary_button_opens", { label, target: target.url });
        }
        return label;
      }
    }
    throw new Error("Unhandled Pop-up item summary", { cause: kind satisfies never });
  };

  const toSectionSummary = ({ background, contentPosition }: TPopupSectionSummary): string => {
    const backgrounds = {
      none: t("workspace.creatives.popup.summary_background_none"),
      color: t("workspace.creatives.popup.summary_background_color"),
      photo: t("workspace.creatives.popup.summary_background_photo"),
    };
    const positions = {
      left: t("workspace.creatives.popup.summary_position_left"),
      middle: t("workspace.creatives.popup.summary_position_middle"),
      right: t("workspace.creatives.popup.summary_position_right"),
    };
    return t("workspace.creatives.popup.summary_section", {
      background: backgrounds[background],
      position: positions[contentPosition],
    });
  };

  const accessibleNameError = issues.includes("popup_name_missing")
    ? t("workspace.creatives.popup.issue_name_missing")
    : null;
  // Asked for once there is content to name, or when publishing finds the name missing: not on an empty Pop-up.
  const showsAccessibleName =
    showsPopupAccessibleName(content, language) &&
    (content.sections.some((section) => section.items.length > 0) || accessibleNameError !== null);
  const accessibleName = readPopupText(content.accessibleName, language);
  const accessibleNameLimitId = `${ids}-accessible-name-limit`;
  const heldSurveyId = getPopupHeldSurveyId(content);
  const notAllowedSurveyIds =
    heldSurveyId && surveyPicker.getKnownSurvey(heldSurveyId)?.notAllowed ? [heldSurveyId] : [];
  const contentMissingError = issues.includes("popup_content_missing")
    ? t("workspace.creatives.popup.issue_content_missing")
    : null;

  return (
    <>
      {/* An empty Pop-up's reason, beside the Section its dot marks. */}
      <FieldError message={contentMissingError} />
      <ContentList<TPopupSection>
        sections={content.sections}
        onChange={setSections}
        itemTypes={itemTypes}
        createSection={() => createPopupSection(createId())}
        limits={LIMITS}
        errorIds={getPopupErrorRowIds(content, language, issues, { notAllowedSurveyIds })}
        getSectionLabel={(_section, index) =>
          t("workspace.creatives.popup.section_number", { number: index + 1 })
        }
        getSectionSummary={(section) => toSectionSummary(getPopupSectionSummary(section))}
        getItemSummary={(item) =>
          toItemSummary(getPopupItemSummary(item, { language, destination: form.destination, surveyName }))
        }
        renderSectionSettings={(section) => (
          <PopupSectionSettings
            section={section}
            onChange={(next) => updateSections((sections) => replaceSection(sections, next))}
            onPatch={(patch) => updateSections((sections) => patchPopupSection(sections, section.id, patch))}
            workspaceId={surveyPicker.workspaceId}
            isStorageConfigured={context.isStorageConfigured}
          />
        )}
        renderItemSettings={(item, { hasError }) => (
          <PopupItemSettings
            item={item}
            hasError={hasError}
            onChange={(next) => updateSections((sections) => replaceItem(sections, next))}
            onPatch={(patch) => updateSections((sections) => patchPopupItem(sections, item.id, patch))}
            context={{
              form,
              language,
              workspaceId: surveyPicker.workspaceId,
              isStorageConfigured: context.isStorageConfigured,
              brandKitLogoUrl: context.brandKitLogoUrl,
              surveyPicker,
              heldSurveyId: context.storedHeldSurveyId,
              frameRadius: context.frameRadius,
              setDestination: (destination) => setForm((current) => ({ ...current, destination })),
              issues,
            }}
          />
        )}
      />
      {showsAccessibleName && (
        <EditorPanel
          title={t("workspace.creatives.popup.accessible_name")}
          description={t("workspace.creatives.popup.accessible_name_help")}
          icon={SpeechIcon}>
          <div className="space-y-1.5">
            <Input
              id={`${ids}-accessible-name`}
              aria-label={t("workspace.creatives.popup.accessible_name")}
              maxLength={POPUP_MAX_PLAIN_TEXT_LENGTH}
              isInvalid={accessibleNameError !== null}
              value={accessibleName}
              onChange={(event) =>
                updatePopup((popup) => ({
                  ...popup,
                  accessibleName: withPopupText(popup.accessibleName, language, event.target.value),
                }))
              }
              {...getFieldErrorAria(`${ids}-accessible-name-error`, accessibleNameError)}
              {...(!accessibleNameError &&
                showsPopupTextLimit(accessibleName.length, POPUP_MAX_PLAIN_TEXT_LENGTH) && {
                  "aria-describedby": accessibleNameLimitId,
                })}
            />
            <PopupTextLimit
              id={accessibleNameLimitId}
              length={accessibleName.length}
              max={POPUP_MAX_PLAIN_TEXT_LENGTH}
            />
            <FieldError id={`${ids}-accessible-name-error`} message={accessibleNameError} />
          </div>
        </EditorPanel>
      )}
    </>
  );
};
