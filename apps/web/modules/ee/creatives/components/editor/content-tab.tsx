"use client";

import {
  type LucideIcon,
  MegaphoneIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  MousePointerClickIcon,
  SparklesIcon,
  SquareMousePointerIcon,
} from "lucide-react";
import { type Dispatch, type SetStateAction, useId } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Editor } from "@/modules/ui/components/editor";
import { Input } from "@/modules/ui/components/input";
import { Switch } from "@/modules/ui/components/switch";
import { BANNER_EXCLUDED_TOOLBAR_ITEMS, bannerHtmlToRuns, bannerRunsToHtml } from "../../lib/banner-text";
import type {
  TBannerForm,
  TCreativeEditorForm,
  TFeedbackButtonForm,
  TFeedbackButtonIcon,
} from "../../lib/editor-form";
import type { TPublishIssue } from "../../lib/publish-check";
import { CREATIVE_TYPE_ICONS } from "../creative-icons";
import { EditorField, EditorPanel } from "./editor-primitives";
import { OnClickChoices, type TPopupPickerContext, type TSurveyPickerContext } from "./on-click-fields";
import { PopupContent, type TPopupContentContext } from "./popup/popup-content";

type TSetForm = Dispatch<SetStateAction<TCreativeEditorForm>>;

/** v3 text values hold at most 200 characters (`CreativeText`). */
export const MAX_TEXT_LENGTH = 200;

const ICONS: Record<TFeedbackButtonIcon, LucideIcon> = {
  messageSquare: MessageSquareIcon,
  messageCircle: MessageCircleIcon,
  megaphone: MegaphoneIcon,
  sparkles: SparklesIcon,
};
const ICON_OPTIONS = Object.keys(ICONS) as TFeedbackButtonIcon[];

const updateFeedbackButton =
  (patch: Partial<Omit<TFeedbackButtonForm, "type">>) =>
  (form: TCreativeEditorForm): TCreativeEditorForm =>
    form.content.type === "feedbackButton" ? { ...form, content: { ...form.content, ...patch } } : form;

const updateBanner =
  (patch: Partial<Omit<TBannerForm, "type">>) =>
  (form: TCreativeEditorForm): TCreativeEditorForm =>
    form.content.type === "banner" ? { ...form, content: { ...form.content, ...patch } } : form;

const IconPicker = ({
  value,
  onChange,
  labelId,
}: Readonly<{
  value: TFeedbackButtonIcon | null;
  onChange: (icon: TFeedbackButtonIcon | null) => void;
  labelId: string;
}>) => {
  const { t } = useTranslation();
  const iconLabels: Record<TFeedbackButtonIcon, string> = {
    messageSquare: t("workspace.creatives.editor.icon_message_square"),
    messageCircle: t("workspace.creatives.editor.icon_message_circle"),
    megaphone: t("workspace.creatives.editor.icon_megaphone"),
    sparkles: t("workspace.creatives.editor.icon_sparkles"),
  };
  const optionClass = (isSelected: boolean) =>
    cn(
      "flex h-9 min-w-9 cursor-pointer items-center justify-center rounded-md border px-2.5 text-sm transition-colors has-focus-visible:ring-2 has-focus-visible:ring-slate-400",
      isSelected
        ? "border-slate-900 bg-slate-900 text-white"
        : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
    );
  return (
    <div role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap gap-1.5">
      {[null, ...ICON_OPTIONS].map((icon) => {
        const Icon = icon === null ? null : ICONS[icon];
        return (
          <label key={icon ?? "none"} className={optionClass(value === icon)}>
            <input
              type="radio"
              className="sr-only"
              name={labelId}
              checked={value === icon}
              aria-label={icon === null ? undefined : iconLabels[icon]}
              onChange={() => onChange(icon)}
            />
            {Icon ? <Icon className="size-4" /> : t("workspace.creatives.editor.icon_none")}
          </label>
        );
      })}
    </div>
  );
};

type TOnClickPanelProps = {
  destination: TCreativeEditorForm["destination"];
  languages: TCreativeEditorForm["languages"];
  setForm: TSetForm;
  surveyPicker: TSurveyPickerContext;
  issues: TPublishIssue[];
  popupPicker: TPopupPickerContext | null;
};

const OnClickPanel = ({
  destination,
  languages,
  setForm,
  surveyPicker,
  issues,
  popupPicker,
}: Readonly<TOnClickPanelProps>) => {
  const { t } = useTranslation();
  return (
    <EditorPanel title={t("workspace.creatives.editor.on_click")} icon={MousePointerClickIcon}>
      <OnClickChoices
        destination={destination}
        languages={languages}
        onChange={(next) => setForm((form) => ({ ...form, destination: next }))}
        surveyPicker={surveyPicker}
        issues={issues}
        popupPicker={popupPicker}
      />
    </EditorPanel>
  );
};

const FeedbackButtonContent = ({
  content,
  setForm,
  issues,
}: Readonly<{ content: TFeedbackButtonForm; setForm: TSetForm; issues: TPublishIssue[] }>) => {
  const { t } = useTranslation();
  const ids = useId();
  return (
    <EditorPanel title={t("workspace.creatives.editor.button")} icon={CREATIVE_TYPE_ICONS.feedback_button}>
      <EditorField label={t("common.label")} htmlFor={`${ids}-label`}>
        <Input
          id={`${ids}-label`}
          placeholder={t("workspace.creatives.editor.label_placeholder")}
          maxLength={MAX_TEXT_LENGTH}
          isInvalid={issues.includes("label_missing")}
          aria-invalid={issues.includes("label_missing") || undefined}
          value={content.label}
          onChange={(event) => setForm(updateFeedbackButton({ label: event.target.value }))}
        />
      </EditorField>
      <div className="space-y-1.5">
        <p id={`${ids}-icon`} className="flex items-baseline gap-1.5 text-sm font-medium text-slate-700">
          {t("workspace.creatives.editor.icon")}
          <span className="text-xs font-normal text-slate-400">{t("common.optional")}</span>
        </p>
        <IconPicker
          labelId={`${ids}-icon`}
          value={content.icon}
          onChange={(icon) => setForm(updateFeedbackButton({ icon }))}
        />
      </div>
    </EditorPanel>
  );
};

const BannerContent = ({
  content,
  setForm,
  issues,
}: Readonly<{ content: TBannerForm; setForm: TSetForm; issues: TPublishIssue[] }>) => {
  const { t } = useTranslation();
  const ids = useId();
  const messageLabelId = `${ids}-message-label`;

  return (
    <>
      <EditorPanel title={t("workspace.creatives.editor.message")} icon={CREATIVE_TYPE_ICONS.banner}>
        <div className="space-y-1.5">
          <p id={messageLabelId} className="text-sm font-medium text-slate-700">
            {t("workspace.creatives.editor.message_text")}
          </p>
          {/* The editor reads `getText` once, on mount, and reports every change as HTML. */}
          <Editor
            id={messageLabelId}
            disableLists
            excludedToolbarItems={BANNER_EXCLUDED_TOOLBAR_ITEMS}
            isExternalUrlsAllowed
            placeholder={t("workspace.creatives.editor.message_placeholder")}
            isInvalid={issues.includes("message_missing")}
            keepEscapedText
            getText={() => bannerRunsToHtml(content.message)}
            setText={(html) => setForm(updateBanner({ message: bannerHtmlToRuns(html) }))}
          />
        </div>
        <div className="flex items-center justify-between gap-4 rounded-lg bg-slate-50 px-3 py-2.5">
          <label htmlFor={`${ids}-dismissible`} className="text-sm text-slate-700">
            {t("workspace.creatives.editor.dismissible")}
          </label>
          <Switch
            id={`${ids}-dismissible`}
            checked={content.dismissible}
            onCheckedChange={(dismissible) => setForm(updateBanner({ dismissible }))}
          />
        </div>
        <EditorField
          label={t("workspace.creatives.editor.accessible_name")}
          htmlFor={`${ids}-accessible-name`}
          hint={t("common.optional")}>
          <p id={`${ids}-accessible-name-description`} className="text-xs text-slate-500">
            {t("workspace.creatives.editor.accessible_name_description")}
          </p>
          <Input
            id={`${ids}-accessible-name`}
            placeholder={t("workspace.creatives.editor.accessible_name_default")}
            maxLength={MAX_TEXT_LENGTH}
            aria-describedby={`${ids}-accessible-name-description`}
            value={content.accessibleName}
            onChange={(event) => setForm(updateBanner({ accessibleName: event.target.value }))}
          />
        </EditorField>
      </EditorPanel>

      <EditorPanel title={t("workspace.creatives.editor.button")} icon={SquareMousePointerIcon}>
        <div className="flex items-center justify-between gap-4">
          <label htmlFor={`${ids}-has-button`} className="space-y-0.5">
            <span className="block text-sm font-medium text-slate-900">
              {t("workspace.creatives.editor.add_button")}
            </span>
            <span className="block text-xs text-slate-500">
              {t("workspace.creatives.editor.add_button_description")}
            </span>
          </label>
          <Switch
            id={`${ids}-has-button`}
            checked={content.hasButton}
            onCheckedChange={(hasButton) =>
              setForm(
                updateBanner(
                  hasButton && !content.buttonLabel
                    ? { hasButton, buttonLabel: t("workspace.creatives.editor.default_button_label") }
                    : { hasButton }
                )
              )
            }
          />
        </div>
        {content.hasButton && (
          <EditorField label={t("workspace.creatives.editor.button_label")} htmlFor={`${ids}-button-label`}>
            <Input
              id={`${ids}-button-label`}
              placeholder={t("workspace.creatives.editor.button_label_placeholder")}
              maxLength={MAX_TEXT_LENGTH}
              isInvalid={issues.includes("button_label_missing")}
              aria-invalid={issues.includes("button_label_missing") || undefined}
              value={content.buttonLabel}
              onChange={(event) => setForm(updateBanner({ buttonLabel: event.target.value }))}
            />
          </EditorField>
        )}
      </EditorPanel>
    </>
  );
};

export const ContentTab = ({
  form,
  setForm,
  surveyPicker,
  issues,
  popup,
  popupPicker = null,
}: Readonly<{
  form: TCreativeEditorForm;
  setForm: TSetForm;
  surveyPicker: TSurveyPickerContext;
  issues: TPublishIssue[];
  /** What a Pop-up's Content tab needs beyond the form. */
  popup: TPopupContentContext;
  /** The Pop-up picker of a Feedback button's or a Banner's On click. */
  popupPicker?: TPopupPickerContext | null;
}>) => {
  const { content } = form;
  if (content.type === "popup") {
    return (
      <PopupContent
        form={form}
        content={content}
        setForm={setForm}
        surveyPicker={surveyPicker}
        issues={issues}
        context={popup}
      />
    );
  }
  const onClick = (
    <OnClickPanel
      destination={form.destination}
      languages={form.languages}
      setForm={setForm}
      surveyPicker={surveyPicker}
      issues={issues}
      popupPicker={popupPicker}
    />
  );

  if (content.type === "banner") {
    return (
      <>
        <BannerContent content={content} setForm={setForm} issues={issues} />
        {content.hasButton && onClick}
      </>
    );
  }

  return (
    <>
      <FeedbackButtonContent content={content} setForm={setForm} issues={issues} />
      {onClick}
    </>
  );
};
