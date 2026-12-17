"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { ContentListSetting } from "@/modules/ui/components/content-list";
import { Editor } from "@/modules/ui/components/editor";
import { getFieldErrorAria } from "@/modules/ui/components/field-error";
import { FileInput } from "@/modules/ui/components/file-input";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { TabToggle } from "@/modules/ui/components/tab-toggle";
import { BANNER_EXCLUDED_TOOLBAR_ITEMS, bannerHtmlToRuns, bannerRunsToHtml } from "../../../lib/banner-text";
import type { TCreativeEditorForm } from "../../../lib/editor-form";
import { HELD_SURVEY_TYPES, type TPopupItem } from "../../../lib/popup";
import {
  type TPopupItemPatch,
  readPopupRichText,
  readPopupText,
  withPopupText,
} from "../../../lib/popup-editor";
import {
  POPUP_IMAGE_EXTENSIONS,
  POPUP_MAX_IMAGE_SIZE_MB,
  POPUP_MAX_PLAIN_TEXT_LENGTH,
  POPUP_MAX_TEXT_LENGTH,
  POPUP_MAX_TEXT_RUNS,
} from "../../../lib/popup-limits";
import type { TPublishIssue } from "../../../lib/publish-check";
import { POPUP_PADDING } from "../../../lib/style";
import { OnClickChoices, SurveyPicker, type TSurveyPickerContext } from "../on-click-fields";
import { PopupTextLimit, showsPopupTextLimit } from "./popup-text-limit";

/** What an open item row needs beyond the item itself. */
export type TPopupItemSettingsContext = Readonly<{
  form: TCreativeEditorForm;
  /** The language the Content tab writes in. */
  language: string;
  workspaceId: string;
  isStorageConfigured: boolean;
  /** The Pop-up's brand kit logo: `undefined` while unknown, `null` when the kit has none. */
  brandKitLogoUrl: string | null | undefined;
  surveyPicker: TSurveyPickerContext;
  /** The survey the stored Pop-up holds, which stays selectable whatever it became. */
  heldSurveyId: string | null;
  setDestination: (destination: TCreativeEditorForm["destination"]) => void;
  issues: readonly TPublishIssue[];
}>;

type TItemProps<T extends TPopupItem["type"]> = Readonly<{
  item: Extract<TPopupItem, { type: T }>;
  onChange: (item: Extract<TPopupItem, { type: T }>) => void;
  /** Merges fields into the item as it is when it runs: for an upload, which finishes after other edits. */
  onPatch: (patch: TPopupItemPatch<Extract<TPopupItem, { type: T }>>) => void;
  hasError: boolean;
  context: TPopupItemSettingsContext;
}>;

const IMAGE_EXTENSIONS = [...POPUP_IMAGE_EXTENSIONS];

/** The share of the content's width an Image takes at each width (the renderer's `data-width`). */
const IMAGE_WIDTH_SHARE = { small: 0.25, medium: 0.5, full: 1 } as const;

/** The share of a Section's inner width content set left or right takes on desktop (the renderer's). */
const SIDE_CONTENT_SHARE = 0.6;

/**
 * The width an Image's content is drawn within on desktop, as the renderer lays it out: the dialog less
 * its padding on both sides, and 60 % of that in a Section whose content sits left or right.
 */
const getImageContentWidth = (form: TCreativeEditorForm, itemId: string): number | null => {
  if (form.styling.type !== "popup" || form.content.type !== "popup") return null;
  const { width, theme } = form.styling;
  const padding = (theme.customStyles ? theme.padding.desktop : null) ?? POPUP_PADDING.desktop;
  const section = form.content.sections.find(({ items }) => items.some(({ id }) => id === itemId));
  const inner = width - 2 * padding;
  return section && section.contentPosition !== "middle" ? inner * SIDE_CONTENT_SHARE : inner;
};

/** An uploaded image's own width in px, once it has loaded; `null` before, or for none. */
const useNaturalWidth = (url: string | null): number | null => {
  const [measured, setMeasured] = useState<{ url: string; width: number } | null>(null);
  useEffect(() => {
    if (!url) return;
    const image = new globalThis.Image();
    image.onload = () => setMeasured({ url, width: image.naturalWidth });
    image.src = url;
    return () => {
      image.onload = null;
    };
  }, [url]);
  return measured?.url === url ? measured.width : null;
};

/** The aria a capped plain-text input takes: its error, else its count once that shows. */
const getTextFieldAria = (id: string, error: string | null, length: number) => {
  if (error) return getFieldErrorAria(`${id}-error`, error);
  return showsPopupTextLimit(length, POPUP_MAX_PLAIN_TEXT_LENGTH)
    ? { "aria-describedby": `${id}-limit` }
    : {};
};

const ImageSettings = ({ item, onChange, onPatch, hasError, context }: TItemProps<"image">) => {
  const { t } = useTranslation();
  const id = `popup-item-${item.id}`;
  const fileError =
    hasError && item.source === "upload" && !item.url
      ? t("workspace.creatives.popup.issue_image_missing")
      : null;
  const alt = readPopupText(item.alt, context.language);
  const naturalWidth = useNaturalWidth(item.source === "upload" ? item.url : null);
  const contentWidth = getImageContentWidth(context.form, item.id);
  // Drawn wider than the file is, an image is stretched and looks blurry (a 40 px icon at Full width).
  const isStretched =
    naturalWidth !== null &&
    contentWidth !== null &&
    naturalWidth < contentWidth * IMAGE_WIDTH_SHARE[item.width];
  return (
    <>
      <ContentListSetting
        label={t("workspace.creatives.popup.image_source")}
        labelId={`${id}-source-toggle-label`}
        help={t("workspace.creatives.popup.image_source_help")}>
        <div className="w-64">
          <TabToggle
            id={`${id}-source`}
            value={item.source}
            onChange={(source) => onChange({ ...item, source })}
            options={[
              { value: "brandKitLogo", label: t("workspace.creatives.popup.brand_kit_logo") },
              { value: "upload", label: t("workspace.creatives.popup.upload") },
            ]}
          />
        </div>
      </ContentListSetting>
      {item.source === "brandKitLogo" && context.brandKitLogoUrl === null && (
        <ContentListSetting>
          <Alert variant="warning" alertRole="status">
            <AlertDescription>{t("workspace.creatives.popup.brand_kit_has_no_logo")}</AlertDescription>
          </Alert>
        </ContentListSetting>
      )}
      {item.source === "upload" && (
        // The file input's own id (`FileInput` suffixes its uploader's name), so the label and error name it.
        <ContentListSetting htmlFor={`${id}-file-selected-file`} error={fileError}>
          <Label htmlFor={`${id}-file-selected-file`} className="sr-only">
            {t("workspace.creatives.popup.image_file")}
          </Label>
          <FileInput
            id={`${id}-file`}
            allowedFileExtensions={IMAGE_EXTENSIONS}
            maxSizeInMB={POPUP_MAX_IMAGE_SIZE_MB}
            imageFit="contain"
            workspaceId={context.workspaceId}
            isStorageConfigured={context.isStorageConfigured}
            fileUrl={item.url ?? undefined}
            onFileUpload={(urls) => onPatch({ url: urls?.[0] ?? null })}
          />
        </ContentListSetting>
      )}
      <ContentListSetting
        label={t("workspace.creatives.popup.image_width")}
        labelId={`${id}-width-toggle-label`}>
        <div className="w-64">
          <TabToggle
            id={`${id}-width`}
            value={item.width}
            onChange={(width) => onChange({ ...item, width })}
            options={[
              { value: "small", label: t("workspace.creatives.popup.width_small") },
              { value: "medium", label: t("workspace.creatives.popup.width_medium") },
              { value: "full", label: t("workspace.creatives.popup.width_full") },
            ]}
          />
        </div>
      </ContentListSetting>
      {isStretched && (
        <ContentListSetting>
          <Alert variant="warning" size="small" alertRole="status">
            <AlertDescription>
              {item.width === "small"
                ? t("workspace.creatives.popup.image_stretched_hint_small", { width: naturalWidth })
                : t("workspace.creatives.popup.image_stretched_hint", { width: naturalWidth })}
            </AlertDescription>
          </Alert>
        </ContentListSetting>
      )}
      <ContentListSetting
        label={t("workspace.creatives.popup.image_alt")}
        help={t("workspace.creatives.popup.image_alt_help")}
        htmlFor={`${id}-alt`}>
        <div className="w-56">
          <Input
            id={`${id}-alt`}
            maxLength={POPUP_MAX_PLAIN_TEXT_LENGTH}
            value={alt}
            onChange={(event) =>
              onChange({ ...item, alt: withPopupText(item.alt, context.language, event.target.value) })
            }
            {...getTextFieldAria(`${id}-alt`, null, alt.length)}
          />
          <PopupTextLimit id={`${id}-alt-limit`} length={alt.length} max={POPUP_MAX_PLAIN_TEXT_LENGTH} />
        </div>
      </ContentListSetting>
    </>
  );
};

const HeadlineSettings = ({ item, onChange, hasError, context }: TItemProps<"headline">) => {
  const { t } = useTranslation();
  const id = `popup-item-${item.id}-text`;
  const text = readPopupText(item.text, context.language);
  const error = hasError ? t("workspace.creatives.popup.issue_name_missing") : null;
  // The whole line: a Headline runs up to 200 characters.
  return (
    <ContentListSetting htmlFor={id} error={error}>
      <div className="space-y-1.5">
        <Label htmlFor={id} className={cn("text-sm font-medium text-slate-800", error && "text-red-700")}>
          {t("workspace.creatives.popup.headline_text")}
        </Label>
        <Input
          id={id}
          maxLength={POPUP_MAX_PLAIN_TEXT_LENGTH}
          isInvalid={hasError}
          value={text}
          onChange={(event) =>
            onChange({ ...item, text: withPopupText(item.text, context.language, event.target.value) })
          }
          {...getTextFieldAria(id, error, text.length)}
        />
        <PopupTextLimit id={`${id}-limit`} length={text.length} max={POPUP_MAX_PLAIN_TEXT_LENGTH} />
      </div>
    </ContentListSetting>
  );
};

const TextSettings = ({ item, onChange, hasError, context }: TItemProps<"text">) => {
  const { t } = useTranslation();
  const id = `popup-item-${item.id}-text`;
  // The only problem a Text can have: over its characters or runs (the counter shows which).
  const error = hasError
    ? t("workspace.creatives.popup.issue_text_too_long", {
        max: POPUP_MAX_TEXT_LENGTH,
        runs: POPUP_MAX_TEXT_RUNS,
      })
    : null;
  return (
    <ContentListSetting htmlFor={id} error={error}>
      <p id={id} className="sr-only">
        {t("workspace.creatives.popup.item_text")}
      </p>
      {/* The editor reads `getText` once, on mount: keyed by language, it starts over per language. */}
      <Editor
        key={context.language}
        id={id}
        disableLists
        excludedToolbarItems={BANNER_EXCLUDED_TOOLBAR_ITEMS}
        isExternalUrlsAllowed
        keepEscapedText
        characterLimit={POPUP_MAX_TEXT_LENGTH}
        isInvalid={hasError}
        ariaDescribedBy={error ? `${id}-error` : undefined}
        placeholder={t("workspace.creatives.popup.text_placeholder")}
        getText={() => bannerRunsToHtml(readPopupRichText(item.text, context.language))}
        setText={(html) =>
          onChange({ ...item, text: withPopupText(item.text, context.language, bannerHtmlToRuns(html)) })
        }
      />
    </ContentListSetting>
  );
};

const SurveySettings = ({ item, onChange, hasError, context }: TItemProps<"survey">) => {
  const { t } = useTranslation();
  const { surveyPicker, heldSurveyId } = context;
  const id = `popup-item-${item.id}-survey`;
  const getError = () => {
    if (!hasError) return null;
    return item.surveyId === null
      ? t("workspace.creatives.popup.issue_survey_missing")
      : t("workspace.creatives.popup.issue_survey_not_allowed");
  };
  const error = getError();
  return (
    <ContentListSetting htmlFor={id} error={error}>
      <div className="space-y-2">
        <Label htmlFor={id} className="text-sm font-medium text-slate-800">
          {t("workspace.creatives.popup.survey_label")}
        </Label>
        <p id={`${id}-help`} className="text-xs text-slate-500">
          {t("workspace.creatives.popup.survey_help")}
        </p>
        <SurveyPicker
          id={id}
          aria-describedby={error ? `${id}-error` : `${id}-help`}
          workspaceId={surveyPicker.workspaceId}
          survey={item.surveyId ? surveyPicker.getKnownSurvey(item.surveyId) : null}
          linkedSurvey={heldSurveyId ? surveyPicker.getKnownSurvey(heldSurveyId) : null}
          onChange={(survey) => {
            surveyPicker.onPickSurvey(survey);
            onChange({ ...item, surveyId: survey.id });
          }}
          isInvalid={hasError}
          languages={context.form.languages}
          types={HELD_SURVEY_TYPES}
          hint="none"
        />
      </div>
    </ContentListSetting>
  );
};

const ButtonSettings = ({ item, onChange, hasError, context }: TItemProps<"button">) => {
  const { t } = useTranslation();
  const id = `popup-item-${item.id}-label`;
  const label = readPopupText(item.label, context.language);
  const labelError =
    hasError && label.trim() === "" ? t("workspace.creatives.popup.issue_button_label_missing") : null;
  return (
    <>
      <ContentListSetting
        label={t("workspace.creatives.editor.button_label")}
        htmlFor={id}
        error={labelError}>
        <div className="w-56">
          <Input
            id={id}
            maxLength={POPUP_MAX_PLAIN_TEXT_LENGTH}
            isInvalid={labelError !== null}
            value={label}
            onChange={(event) =>
              onChange({ ...item, label: withPopupText(item.label, context.language, event.target.value) })
            }
            {...getTextFieldAria(id, labelError, label.length)}
          />
          <PopupTextLimit id={`${id}-limit`} length={label.length} max={POPUP_MAX_PLAIN_TEXT_LENGTH} />
        </div>
      </ContentListSetting>
      <ContentListSetting>
        <div className="space-y-2">
          <p className="text-sm font-medium text-slate-800">{t("workspace.creatives.editor.on_click")}</p>
          <OnClickChoices
            destination={context.form.destination}
            languages={context.form.languages}
            onChange={context.setDestination}
            surveyPicker={context.surveyPicker}
            issues={context.issues}
          />
        </div>
      </ContentListSetting>
    </>
  );
};

/** An open content item row of a Pop-up: the settings of its type. */
export const PopupItemSettings = ({
  item,
  onChange,
  onPatch,
  hasError,
  context,
}: Readonly<{
  item: TPopupItem;
  onChange: (item: TPopupItem) => void;
  onPatch: (patch: TPopupItemPatch) => void;
  hasError: boolean;
  context: TPopupItemSettingsContext;
}>) => {
  const props = { onChange, onPatch, hasError, context };
  switch (item.type) {
    case "image":
      return <ImageSettings item={item} {...props} />;
    case "headline":
      return <HeadlineSettings item={item} {...props} />;
    case "text":
      return <TextSettings item={item} {...props} />;
    case "survey":
      return <SurveySettings item={item} {...props} />;
    case "button":
      return <ButtonSettings item={item} {...props} />;
  }
};
