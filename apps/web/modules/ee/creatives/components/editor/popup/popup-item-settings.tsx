"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { handleFileUpload } from "@/modules/storage/file-upload";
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
  popupUploads,
  readPopupRichText,
  readPopupText,
  withPopupText,
} from "../../../lib/popup-editor";
import { getPopupImageDrawnWidth } from "../../../lib/popup-image-width";
import {
  POPUP_IMAGE_EXTENSIONS,
  POPUP_MAX_IMAGE_SIZE_MB,
  POPUP_MAX_PLAIN_TEXT_LENGTH,
  POPUP_MAX_TEXT_LENGTH,
  POPUP_MAX_TEXT_RUNS,
} from "../../../lib/popup-limits";
import type { TPublishIssue } from "../../../lib/publish-check";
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
  /** The frame's corner radius as the look resolved it, for the drawn image width. */
  frameRadius?: number;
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

/** An uploaded image's own width in px, once it has loaded; `null` before, or for none. */
const useNaturalWidth = (url: string | null): number | null => {
  const [measured, setMeasured] = useState<{ url: string; width: number } | null>(null);
  useEffect(() => {
    if (!url) return undefined;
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
  const drawnWidth = getPopupImageDrawnWidth(context.form, item.id, context.frameRadius);
  // Drawn wider than the file is, an image is stretched and looks blurry (a 40 px icon at Full width).
  const isStretched = naturalWidth !== null && drawnWidth !== null && naturalWidth < drawnWidth;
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
            onChange={(source) => {
              // An upload still running no longer lands, even from a settings row closed since.
              if (source !== item.source) popupUploads.invalidate(item.id);
              onChange({ ...item, source });
            }}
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
            uploadFile={(file) =>
              popupUploads.track(item.id, () => handleFileUpload(file, context.workspaceId, IMAGE_EXTENSIONS))
            }
            onFileUpload={(urls) => {
              const url = urls?.[0] ?? null;
              // An earlier upload finishing after a newer one leaves the newer file in place.
              if (url && !popupUploads.accepts(item.id, url)) return;
              onPatch({ url });
            }}
          />
          <p className="mt-2 text-xs text-slate-500">
            {t("workspace.creatives.popup.image_file_hint", { size: POPUP_MAX_IMAGE_SIZE_MB })}
          </p>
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
          {t("workspace.creatives.popup.item_headline")}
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
  const { type } = item;
  switch (type) {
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
  throw new Error("Unhandled Pop-up item type", { cause: type satisfies never });
};
