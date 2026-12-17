"use client";

import { useTranslation } from "react-i18next";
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
import type { TPopupItem } from "../../../lib/popup";
import { readPopupRichText, readPopupText, withPopupText } from "../../../lib/popup-editor";
import {
  POPUP_IMAGE_EXTENSIONS,
  POPUP_MAX_IMAGE_SIZE_MB,
  POPUP_MAX_PLAIN_TEXT_LENGTH,
  POPUP_MAX_TEXT_LENGTH,
} from "../../../lib/popup-limits";
import type { TPublishIssue } from "../../../lib/publish-check";
import { OnClickChoices, SurveyPicker, type TSurveyPickerContext } from "../on-click-fields";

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
  hasError: boolean;
  context: TPopupItemSettingsContext;
}>;

const IMAGE_EXTENSIONS = [...POPUP_IMAGE_EXTENSIONS];

const ImageSettings = ({ item, onChange, hasError, context }: TItemProps<"image">) => {
  const { t } = useTranslation();
  const id = `popup-item-${item.id}`;
  const fileError =
    hasError && item.source === "upload" && !item.url
      ? t("workspace.creatives.popup.issue_image_missing")
      : null;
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
            onFileUpload={(urls) => onChange({ ...item, url: urls?.[0] ?? null })}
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
      <ContentListSetting
        label={t("workspace.creatives.popup.image_alt")}
        help={t("workspace.creatives.popup.image_alt_help")}
        htmlFor={`${id}-alt`}>
        <Input
          id={`${id}-alt`}
          className="w-56"
          maxLength={POPUP_MAX_PLAIN_TEXT_LENGTH}
          value={readPopupText(item.alt, context.language)}
          onChange={(event) =>
            onChange({ ...item, alt: withPopupText(item.alt, context.language, event.target.value) })
          }
        />
      </ContentListSetting>
    </>
  );
};

const HeadlineSettings = ({ item, onChange, hasError, context }: TItemProps<"headline">) => {
  const { t } = useTranslation();
  const id = `popup-item-${item.id}-text`;
  const error = hasError ? t("workspace.creatives.popup.issue_name_missing") : null;
  return (
    <ContentListSetting label={t("workspace.creatives.popup.headline_text")} htmlFor={id} error={error}>
      <Input
        id={id}
        className="w-64"
        maxLength={POPUP_MAX_PLAIN_TEXT_LENGTH}
        isInvalid={hasError}
        value={readPopupText(item.text, context.language)}
        onChange={(event) =>
          onChange({ ...item, text: withPopupText(item.text, context.language, event.target.value) })
        }
        {...getFieldErrorAria(`${id}-error`, error)}
      />
    </ContentListSetting>
  );
};

const TextSettings = ({ item, onChange, context }: TItemProps<"text">) => {
  const { t } = useTranslation();
  const id = `popup-item-${item.id}-text`;
  return (
    <ContentListSetting>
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
        placeholder={t("workspace.creatives.popup.text_placeholder")}
        getText={() => bannerRunsToHtml(readPopupRichText(item.text, context.language))}
        setText={(html) =>
          onChange({ ...item, text: withPopupText(item.text, context.language, bannerHtmlToRuns(html)) })
        }
      />
    </ContentListSetting>
  );
};

/** A Pop-up holds Intercept surveys only: they run on a page. */
const HELD_SURVEY_TYPES = ["app"] as const;

const SurveySettings = ({ item, onChange, hasError, context }: TItemProps<"survey">) => {
  const { t } = useTranslation();
  const { surveyPicker, heldSurveyId } = context;
  const id = `popup-item-${item.id}-survey`;
  const error = hasError ? t("workspace.creatives.popup.issue_survey_missing") : null;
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
        <Input
          id={id}
          className="w-56"
          maxLength={POPUP_MAX_PLAIN_TEXT_LENGTH}
          isInvalid={labelError !== null}
          value={label}
          onChange={(event) =>
            onChange({ ...item, label: withPopupText(item.label, context.language, event.target.value) })
          }
          {...getFieldErrorAria(`${id}-error`, labelError)}
        />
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
  hasError,
  context,
}: Readonly<{
  item: TPopupItem;
  onChange: (item: TPopupItem) => void;
  hasError: boolean;
  context: TPopupItemSettingsContext;
}>) => {
  switch (item.type) {
    case "image":
      return <ImageSettings item={item} onChange={onChange} hasError={hasError} context={context} />;
    case "headline":
      return <HeadlineSettings item={item} onChange={onChange} hasError={hasError} context={context} />;
    case "text":
      return <TextSettings item={item} onChange={onChange} hasError={hasError} context={context} />;
    case "survey":
      return <SurveySettings item={item} onChange={onChange} hasError={hasError} context={context} />;
    case "button":
      return <ButtonSettings item={item} onChange={onChange} hasError={hasError} context={context} />;
  }
};
