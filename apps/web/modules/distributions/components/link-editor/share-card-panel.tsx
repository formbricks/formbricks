"use client";

import { ImageIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { FileInput } from "@/modules/ui/components/file-input";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { DISTRIBUTION_SHARE_CARD_DESCRIPTION_MAX, DISTRIBUTION_SHARE_CARD_TITLE_MAX } from "../../lib/limits";
import type { TLinkEditorForm } from "../../lib/link-editor-form";

type TShareCard = TLinkEditorForm["shareCard"];

interface ShareCardPanelProps {
  value: TShareCard;
  onChange: (shareCard: TShareCard) => void;
  /** The language whose texts are edited; the preview shows the same one. */
  language: string;
  onLanguageChange: (language: string) => void;
  languages: { defaultLanguage: string; otherLanguages: string[] };
  /** What an empty field falls back to, as placeholders. */
  fallback: { title: string; description: string };
  workspaceId: string;
  distributionId: string;
  isStorageConfigured: boolean;
  locale: string;
  disabled: boolean;
}

/** The Link's own share card: title and description per language, and one preview image. */
export const ShareCardPanel = ({
  value,
  onChange,
  language,
  onLanguageChange,
  languages,
  fallback,
  workspaceId,
  distributionId,
  isStorageConfigured,
  locale,
  disabled,
}: Readonly<ShareCardPanelProps>) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const allLanguages = [languages.defaultLanguage, ...languages.otherLanguages];
  const setText = (key: "title" | "description", text: string) =>
    onChange({ ...value, [key]: { ...value[key], [language]: text } });
  const isCustom =
    Object.values(value.title).some((text) => text.trim()) ||
    Object.values(value.description).some((text) => text.trim()) ||
    value.ogImage !== "";

  return (
    <EditorPanel
      title={t("workspace.surveys.distributions.editor.share_card")}
      icon={ImageIcon}
      open={open}
      onOpenChange={setOpen}
      summary={
        isCustom
          ? t("workspace.surveys.distributions.editor.share_card_custom")
          : t("workspace.surveys.distributions.editor.share_card_survey_default")
      }
      description={t("workspace.surveys.distributions.editor.share_card_description")}>
      {allLanguages.length > 1 && (
        <div className="space-y-1">
          <Label htmlFor="shareCardLanguage">{t("common.language")}</Label>
          <Select value={language} onValueChange={onLanguageChange}>
            <SelectTrigger id="shareCardLanguage" className="bg-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {allLanguages.map((code) => (
                <SelectItem key={code} value={code}>
                  {getLanguageLabel(code, locale) ?? code}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="space-y-1">
        <Label htmlFor="shareCardTitle">{t("common.title")}</Label>
        <Input
          id="shareCardTitle"
          className="bg-white"
          maxLength={DISTRIBUTION_SHARE_CARD_TITLE_MAX}
          value={value.title[language] ?? ""}
          placeholder={fallback.title}
          onChange={(event) => setText("title", event.target.value)}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="shareCardDescription">{t("common.description")}</Label>
        <p className="text-xs text-slate-500">
          {t("workspace.surveys.distributions.editor.share_card_description_help")}
        </p>
        <Input
          id="shareCardDescription"
          className="bg-white"
          maxLength={DISTRIBUTION_SHARE_CARD_DESCRIPTION_MAX}
          value={value.description[language] ?? ""}
          placeholder={fallback.description}
          onChange={(event) => setText("description", event.target.value)}
        />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium text-slate-800">
          {t("workspace.surveys.distributions.editor.preview_image")}
        </p>
        <p className="text-xs text-slate-500">
          {t("workspace.surveys.distributions.editor.preview_image_help")}
        </p>
        <FileInput
          id={`share-card-image-${distributionId}`}
          allowedFileExtensions={["png", "jpeg", "jpg", "webp"]}
          workspaceId={workspaceId}
          fileUrl={value.ogImage || undefined}
          maxSizeInMB={5}
          isStorageConfigured={isStorageConfigured}
          disabled={disabled}
          onFileUpload={(urls) => onChange({ ...value, ogImage: urls?.[0] ?? "" })}
        />
      </div>
    </EditorPanel>
  );
};
