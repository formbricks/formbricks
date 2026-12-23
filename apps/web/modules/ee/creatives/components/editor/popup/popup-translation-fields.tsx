"use client";

import { type Dispatch, type SetStateAction, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Editor } from "@/modules/ui/components/editor";
import { Input } from "@/modules/ui/components/input";
import { BANNER_EXCLUDED_TOOLBAR_ITEMS, bannerHtmlToRuns, bannerRunsToHtml } from "../../../lib/banner-text";
import type { TCreativeEditorForm, TPopupForm } from "../../../lib/editor-form";
import { readPopupRichText, readPopupText } from "../../../lib/popup-editor";
import { POPUP_MAX_PLAIN_TEXT_LENGTH, POPUP_MAX_TEXT_LENGTH } from "../../../lib/popup-limits";
import {
  type TPopupTranslatableText,
  getPopupTranslatableTexts,
  getRunsToStartFrom,
  withPopupTranslation,
} from "../../../lib/popup-texts";
import { EditorField, EditorPanel } from "../editor-primitives";
import { PopupTextLimit, showsPopupTextLimit } from "./popup-text-limit";

type TSetForm = Dispatch<SetStateAction<TCreativeEditorForm>>;

/**
 * One language's wording of every text of a Pop-up (ENG-4003), grouped by Section so a builder can tell
 * which item a text belongs to. Each field shows the default language's text as its placeholder; a blank
 * one shows visitors the default's.
 */
export const PopupTranslationFields = ({
  content,
  defaultLanguage,
  setForm,
  code,
  languageName,
}: Readonly<{
  content: TPopupForm;
  defaultLanguage: string;
  setForm: TSetForm;
  code: string;
  languageName: string;
}>) => {
  const { t } = useTranslation();
  const ids = useId();
  // The editor reads its text once, on mount: a text started from the default's mounts it again.
  const [restarts, setRestarts] = useState<Record<string, number>>({});
  const texts = getPopupTranslatableTexts(content, defaultLanguage);
  const labels: Record<TPopupTranslatableText["kind"], string> = {
    accessibleName: t("workspace.creatives.popup.accessible_name"),
    headline: t("workspace.creatives.popup.item_headline"),
    text: t("workspace.creatives.popup.item_text"),
    buttonLabel: t("workspace.creatives.editor.button_label"),
    alt: t("workspace.creatives.popup.image_alt"),
  };
  const update = (text: TPopupTranslatableText, value: string | ReturnType<typeof bannerHtmlToRuns>) =>
    setForm((current) =>
      current.content.type === "popup"
        ? { ...current, content: withPopupTranslation(current.content, text, code, value) }
        : current
    );

  const renderField = (text: TPopupTranslatableText) => {
    const id = `${ids}-${text.key}`;
    if (text.kind === "text") {
      const startRuns = getRunsToStartFrom(text, code, defaultLanguage);
      return (
        <div key={text.key} className="space-y-1.5">
          <p id={id} className="text-sm font-medium text-slate-700">
            {labels.text}
          </p>
          {/* The editor reads `getText` once, on mount: keyed by language, it starts over per language. */}
          <Editor
            key={`${code}-${text.key}-${(restarts[text.key] ?? 0).toString()}`}
            id={id}
            disableLists
            excludedToolbarItems={BANNER_EXCLUDED_TOOLBAR_ITEMS}
            isExternalUrlsAllowed
            characterLimit={POPUP_MAX_TEXT_LENGTH}
            placeholder={readPopupRichText(text.map, defaultLanguage)
              .map((run) => run.text)
              .join("")}
            keepEscapedText
            getText={() => bannerRunsToHtml(readPopupRichText(text.map, code))}
            setText={(html) => update(text, bannerHtmlToRuns(html))}
          />
          {startRuns && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                update(text, startRuns);
                setRestarts((current) => ({ ...current, [text.key]: (current[text.key] ?? 0) + 1 }));
              }}>
              {t("workspace.creatives.popup.start_from_default_text")}
            </Button>
          )}
        </div>
      );
    }
    const value = readPopupText(text.map, code);
    return (
      <EditorField key={text.key} label={labels[text.kind]} htmlFor={id}>
        <Input
          id={id}
          dir="auto"
          maxLength={POPUP_MAX_PLAIN_TEXT_LENGTH}
          placeholder={readPopupText(text.map, defaultLanguage)}
          value={value}
          onChange={(event) => update(text, event.target.value)}
          aria-describedby={
            showsPopupTextLimit(value.length, POPUP_MAX_PLAIN_TEXT_LENGTH) ? `${id}-limit` : undefined
          }
        />
        <PopupTextLimit id={`${id}-limit`} length={value.length} max={POPUP_MAX_PLAIN_TEXT_LENGTH} />
      </EditorField>
    );
  };

  const accessibleName = texts.filter((text) => text.kind === "accessibleName");
  const sections = content.sections
    .map((section, sectionIndex) => ({
      id: section.id,
      sectionIndex,
      texts: texts.filter((text) => text.kind !== "accessibleName" && text.sectionIndex === sectionIndex),
    }))
    .filter((section) => section.texts.length > 0);

  return (
    <EditorPanel
      title={t("workspace.creatives.editor.translation_title", { language: languageName })}
      description={t("workspace.creatives.editor.translation_description")}>
      {texts.length === 0 && (
        <p className="text-sm text-slate-500">{t("workspace.creatives.popup.no_texts_to_translate")}</p>
      )}
      {accessibleName.map(renderField)}
      {sections.map((section) => (
        <section
          key={section.id}
          aria-labelledby={`${ids}-${section.id}`}
          className="min-w-0 space-y-3 border-t border-slate-100 pt-3">
          <h4 id={`${ids}-${section.id}`} className="text-xs font-semibold text-slate-500">
            {t("workspace.creatives.popup.section_number", { number: section.sectionIndex + 1 })}
          </h4>
          {section.texts.map(renderField)}
        </section>
      ))}
    </EditorPanel>
  );
};
