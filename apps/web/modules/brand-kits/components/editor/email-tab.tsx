"use client";

import { ImageIcon, PaletteIcon, PanelBottomIcon } from "lucide-react";
import Link from "next/link";
import { type SetStateAction, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TLogo } from "@formbricks/types/workspace";
import { organizationSettingsPath } from "@/modules/settings/lib/routes";
import { Alert, AlertButton, AlertTitle } from "@/modules/ui/components/alert";
import { Editor } from "@/modules/ui/components/editor";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { Label } from "@/modules/ui/components/label";
import { OverridableField } from "@/modules/ui/components/overridable-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { ColorField } from "@/modules/ui/components/styling-fields";
import {
  BRAND_KIT_EMAIL_COLOR_KEYS,
  BRAND_KIT_EMAIL_FONTS,
  BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH,
  EMAIL_FONT_NAMES,
  type TBrandKitEmail,
  type TBrandKitEmailColorKey,
  type TBrandKitEmailFont,
  type TBrandKitEmailInheritedColors,
  getEmailFontStack,
} from "../../email-style";
import { type TBrandKitUploadTarget, uploadBrandKitImage } from "../../lib/api-client";
import { getEmailContrastWarnings } from "../../lib/email-contrast";
import { type TEmailPanelId, getEmailLogoShown, toEmailLogo, toFooterDraft } from "../../lib/email-tab";
import { KitLogoField } from "./kit-logo-field";
import { Swatch } from "./style-panel";
import { useContrastMessages } from "./use-contrast-messages";

/** The Select value of "System font": no font is stored for it, and a Select item needs a value. */
const SYSTEM_FONT_OPTION = "system";

/** The footer editor's toolbar: bold, italic and links only (no lists, headings, underline or recall). */
const FOOTER_EXCLUDED_TOOLBAR_ITEMS = [
  "blockType",
  "underline",
  "bulletList",
  "orderedList",
  "recall",
  "editRecall",
];

interface EmailTabProps {
  organizationId: string;
  email: TBrandKitEmail;
  /** Takes an updater: an upload applies its URL to the email style as it is when the upload finishes. */
  onEmailChange: (update: (current: TBrandKitEmail) => TBrandKitEmail) => void;
  /** What each untouched color shows, from the last preview render; empty fields until the first. */
  inherited: TBrandKitEmailInheritedColors | undefined;
  /** The kit's survey logo and whether its survey style hides it: what a following email logo shows. */
  surveyLogo: TLogo | null;
  isSurveyLogoHidden: boolean;
  uploadTarget: TBrandKitUploadTarget;
  isStorageConfigured: boolean;
  onUploadingChange: (key: string, isUploading: boolean) => void;
  /** The organization's respondent-email branding setting, said in the Footer panel. */
  showFormbricksBranding: boolean;
  onFooterCountChange: (count: number) => void;
  openPanels: ReadonlySet<TEmailPanelId>;
  setPanelOpen: (id: TEmailPanelId, open: boolean) => void;
}

/**
 * The kit editor's Email tab (ENG-7914): the kit's email style in three panels. The logo and colors follow
 * the kit's survey style until they are set here, which `OverridableField` says, and hand back with its
 * reset; the font and the footer text have nothing to follow.
 */
export const EmailTab = ({
  organizationId,
  email,
  onEmailChange,
  inherited,
  surveyLogo,
  isSurveyLogoHidden,
  uploadTarget,
  isStorageConfigured,
  onUploadingChange,
  showFormbricksBranding,
  onFooterCountChange,
  openPanels,
  setPanelOpen,
}: Readonly<EmailTabProps>) => {
  const { t } = useTranslation();
  const idPrefix = useId();
  const footerLabelId = `${idPrefix}-footer`;
  const fontLabelId = `${idPrefix}-font`;
  const fontName = (font: TBrandKitEmailFont | null): string =>
    font === null ? t("workspace.settings.brand_kits.editor.email_font_system") : EMAIL_FONT_NAMES[font];
  const fromSurveyStyle = t("workspace.settings.brand_kits.editor.email_from_survey_style");
  const useSurveyStyle = t("workspace.settings.brand_kits.editor.email_use_survey_style");
  const [footerFirstRender, setFooterFirstRender] = useState(true);

  const panel = (id: TEmailPanelId) => ({
    open: openPanels.has(id),
    onOpenChange: (open: boolean) => setPanelOpen(id, open),
  });
  const set = <K extends keyof TBrandKitEmail>(key: K, value: TBrandKitEmail[K]) =>
    onEmailChange((current) => ({ ...current, [key]: value }));

  // Each color that is hard to read on what it sits on gets the survey tab's warning line.
  const { messages: contrastMessages } = useContrastMessages(getEmailContrastWarnings(email, inherited));

  const colorLabels: Record<TBrandKitEmailColorKey, string> = {
    brand: t("workspace.settings.brand_kits.editor.email_brand"),
    brandText: t("workspace.settings.brand_kits.editor.email_brand_text"),
    cardBackground: t("workspace.settings.brand_kits.editor.email_card_background"),
    cardText: t("workspace.settings.brand_kits.editor.email_card_text"),
    canvasBackground: t("workspace.settings.brand_kits.editor.email_canvas_background"),
    canvasText: t("workspace.settings.brand_kits.editor.email_canvas_text"),
  };

  const setLogo = (next: SetStateAction<TLogo | null>) =>
    onEmailChange((current) => {
      const shown = getEmailLogoShown(current.logo, surveyLogo, isSurveyLogoHidden);
      return { ...current, logo: toEmailLogo(typeof next === "function" ? next(shown) : next) };
    });

  // Never empty: following the survey style, the email's own logo, or none.
  const getEmailLogoSummary = () => {
    if (email.logo === null || email.logo.type === "survey") return fromSurveyStyle;
    return email.logo.type === "custom"
      ? t("workspace.settings.brand_kits.editor.summary_own_logo")
      : t("workspace.settings.brand_kits.editor.summary_no_logo");
  };

  return (
    <>
      <EditorPanel
        title={t("common.logo")}
        icon={ImageIcon}
        summary={getEmailLogoSummary()}
        {...panel("logo")}>
        <OverridableField
          label={t("common.logo")}
          hint={fromSurveyStyle}
          resetLabel={useSurveyStyle}
          onReset={email.logo === null ? undefined : () => set("logo", null)}>
          <KitLogoField
            logo={getEmailLogoShown(email.logo, surveyLogo, isSurveyLogoHidden)}
            onChange={setLogo}
            uploadFile={(file) => uploadBrandKitImage(file, uploadTarget)}
            isStorageConfigured={isStorageConfigured}
            onUploadingChange={(isUploading) => onUploadingChange("emailLogo", isUploading)}
            showLabel={false}
            showBackgroundColor={false}
          />
        </OverridableField>
      </EditorPanel>

      <EditorPanel
        title={t("workspace.settings.brand_kits.editor.colors_and_text")}
        icon={PaletteIcon}
        summary={
          // The colors as one overlapping group, the first in front; the white ring keeps the edges apart.
          <span className="isolate flex -space-x-1.5">
            {BRAND_KIT_EMAIL_COLOR_KEYS.map((key, index) => {
              const color = email[key] ?? inherited?.[key];
              return color ? (
                <span
                  key={key}
                  className="relative flex rounded-full ring-2 ring-white"
                  style={{ zIndex: BRAND_KIT_EMAIL_COLOR_KEYS.length - index }}>
                  <Swatch color={color} />
                </span>
              ) : null;
            })}
          </span>
        }
        {...panel("colors")}>
        <div className="grid grid-cols-2 gap-4">
          {BRAND_KIT_EMAIL_COLOR_KEYS.map((key) => {
            const id = `${idPrefix}-${key}`;
            return (
              <OverridableField
                key={key}
                label={colorLabels[key]}
                htmlFor={id}
                hint={fromSurveyStyle}
                resetLabel={useSurveyStyle}
                onReset={email[key] === null ? undefined : () => set(key, null)}>
                <ColorField
                  id={id}
                  value={email[key]}
                  placeholderColor={inherited?.[key]}
                  onChange={(color) => set(key, color)}
                  warning={contrastMessages[key]}
                />
              </OverridableField>
            );
          })}
        </div>
        {/* Not an OverridableField: survey fonts are web fonts mail clients won't load, so it never follows
            the survey style. Each option is shown in its own font. */}
        <div className="space-y-1">
          <Label id={fontLabelId}>{t("workspace.look.font")}</Label>
          <p id={`${fontLabelId}-description`} className="text-xs text-slate-500">
            {t("workspace.settings.brand_kits.editor.email_font_description")}
          </p>
          <Select
            value={email.font ?? SYSTEM_FONT_OPTION}
            onValueChange={(font) =>
              set("font", font === SYSTEM_FONT_OPTION ? null : (font as TBrandKitEmailFont))
            }>
            <SelectTrigger
              aria-labelledby={fontLabelId}
              aria-describedby={`${fontLabelId}-description`}
              className="bg-white">
              {/* The closed field shows the font's name only, without the list's "Default" label. */}
              <SelectValue>{fontName(email.font)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {/* The reader's own font, set apart from the named fonts as the default. */}
              <SelectItem value={SYSTEM_FONT_OPTION}>
                <span className="flex items-center gap-2">
                  {fontName(null)}
                  <span className="text-xs text-slate-500">{t("common.default")}</span>
                </span>
              </SelectItem>
              <SelectSeparator />
              {BRAND_KIT_EMAIL_FONTS.map((font) => (
                <SelectItem key={font} value={font}>
                  <span style={{ fontFamily: getEmailFontStack(font) }}>{fontName(font)}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </EditorPanel>

      <EditorPanel
        title={t("workspace.settings.brand_kits.editor.email_footer")}
        icon={PanelBottomIcon}
        summary={email.footer ? t("common.on") : t("common.off")}
        {...panel("footer")}>
        {/* Not an OverridableField: a survey style has no footer to follow. Clearing the text removes it. */}
        <div className="space-y-1">
          {/* The editor's contenteditable takes its accessible name from this id. */}
          <Label id={footerLabelId}>{t("workspace.settings.brand_kits.editor.email_footer_text")}</Label>
          <Editor
            id={footerLabelId}
            disableLists
            excludedToolbarItems={FOOTER_EXCLUDED_TOOLBAR_ITEMS}
            isExternalUrlsAllowed
            // The server parses the footer as HTML again: a typed "<Acme>" must stay text, not become a tag.
            keepEscapedText
            getText={() => email.footer ?? ""}
            setText={(html) => set("footer", toFooterDraft(html))}
            firstRender={footerFirstRender}
            setFirstRender={setFooterFirstRender}
            characterLimit={BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH}
            onCharacterCountChange={onFooterCountChange}
          />
        </div>
        <Alert variant="info" size="small" alertRole="status">
          <AlertTitle>
            {showFormbricksBranding
              ? t("workspace.settings.brand_kits.editor.email_branding_shown")
              : t("workspace.settings.brand_kits.editor.email_branding_hidden")}
          </AlertTitle>
          <AlertButton asChild>
            {/* A new tab, as the Edit email style links: a same-tab link would leave the editor's unsaved
                changes without its prompt. */}
            <Link href={organizationSettingsPath(organizationId, "general")} target="_blank">
              {t("workspace.settings.brand_kits.editor.email_branding_change")}
            </Link>
          </AlertButton>
        </Alert>
      </EditorPanel>
    </>
  );
};
