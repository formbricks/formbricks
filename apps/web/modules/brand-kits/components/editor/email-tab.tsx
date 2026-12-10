"use client";

import { ImageIcon, PaletteIcon, PanelBottomIcon } from "lucide-react";
import Link from "next/link";
import { type SetStateAction, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TLogo } from "@formbricks/types/workspace";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { organizationSettingsPath } from "@/modules/settings/lib/routes";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Alert, AlertButton, AlertTitle } from "@/modules/ui/components/alert";
import { Editor } from "@/modules/ui/components/editor";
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
  isSurveyEmailStyled,
} from "../../email-style";
import { type TBrandKitUploadTarget, uploadBrandKitImage } from "../../lib/api-client";
import { type TEmailContrastWarning, getEmailContrastWarnings } from "../../lib/email-contrast";
import {
  type TEmailPanelId,
  getEmailLogoShown,
  toEmailLogo,
  toFooterDraft,
  toStyleSurveyEmails,
} from "../../lib/email-tab";
import { useContrastFieldMessage } from "./kit-contrast-warning";
import { KitLogoField } from "./kit-logo-field";
import { StylePanel, Swatch } from "./style-panel";

/** How long the colors rest before their contrast is measured, as on the survey tab: no flicker mid-drag. */
const CONTRAST_SETTLE_MS = 400;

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
 * The kit editor's Email tab (ENG-7914): whether the survey's own emails use the style, then the kit's email
 * style in three panels. Every field follows the kit's survey style until it is set here, which
 * `OverridableField` says, and hands back with its reset.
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
  const fontName = (font: TBrandKitEmailFont): string =>
    font === "system" ? t("workspace.settings.brand_kits.editor.email_font_system") : EMAIL_FONT_NAMES[font];
  const fromSurveyStyle = t("workspace.settings.brand_kits.editor.email_from_survey_style");
  const useSurveyStyle = t("workspace.settings.brand_kits.editor.email_use_survey_style");
  // The footer editor loads its text once; a reset remounts it empty.
  const [footerEditorKey, setFooterEditorKey] = useState(0);
  const [footerFirstRender, setFooterFirstRender] = useState(true);

  const panel = (id: TEmailPanelId) => ({
    open: openPanels.has(id),
    onOpenChange: (open: boolean) => setPanelOpen(id, open),
  });
  const set = <K extends keyof TBrandKitEmail>(key: K, value: TBrandKitEmail[K]) =>
    onEmailChange((current) => ({ ...current, [key]: value }));

  // Each color that is hard to read on what it sits on gets the survey tab's warning line. Debounced as a
  // string: a new array every render would never settle.
  const settledContrast = useDebouncedValue(
    JSON.stringify(getEmailContrastWarnings(email, inherited)),
    CONTRAST_SETTLE_MS
  );
  const getContrastMessage = useContrastFieldMessage();
  const contrastMessages: Partial<Record<TBrandKitEmailColorKey, string>> = Object.fromEntries(
    (JSON.parse(settledContrast) as TEmailContrastWarning[]).map((warning) => [
      warning.key,
      getContrastMessage(warning),
    ])
  );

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

  const resetFooter = () => {
    set("footer", null);
    setFooterFirstRender(true);
    setFooterEditorKey((key) => key + 1);
  };

  return (
    <>
      {/* Kits that existed before email styles keep their survey emails in Formbricks' look (ADR 0098). */}
      <AdvancedOptionToggle
        htmlId={`${idPrefix}-style-survey-emails`}
        isChecked={isSurveyEmailStyled(email)}
        onToggle={(checked) => set("styleSurveyEmails", toStyleSurveyEmails(checked))}
        title={t("workspace.settings.brand_kits.editor.email_style_survey_emails")}
        description={t("workspace.settings.brand_kits.editor.email_style_survey_emails_description")}
        customContainerClass="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-xs"
      />
      <StylePanel
        title={t("common.logo")}
        icon={ImageIcon}
        summary={email.logo === null ? fromSurveyStyle : undefined}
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
      </StylePanel>

      <StylePanel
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
            value={email.font ?? "system"}
            onValueChange={(font) => set("font", font === "system" ? null : (font as TBrandKitEmailFont))}>
            <SelectTrigger
              aria-labelledby={fontLabelId}
              aria-describedby={`${fontLabelId}-description`}
              className="bg-white">
              {/* The closed field shows the font's name only, without the list's "Default" label. */}
              <SelectValue>{fontName(email.font ?? "system")}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {/* The reader's own font, set apart from the named fonts as the default. */}
              <SelectItem value="system">
                <span className="flex items-center gap-2">
                  {fontName("system")}
                  <span className="text-xs text-slate-500">{t("common.default")}</span>
                </span>
              </SelectItem>
              <SelectSeparator />
              {BRAND_KIT_EMAIL_FONTS.filter((font) => font !== "system").map((font) => (
                <SelectItem key={font} value={font}>
                  <span style={{ fontFamily: getEmailFontStack(font) }}>{fontName(font)}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </StylePanel>

      <StylePanel
        title={t("workspace.settings.brand_kits.editor.email_footer")}
        icon={PanelBottomIcon}
        {...panel("footer")}>
        <OverridableField
          label={t("workspace.settings.brand_kits.editor.email_footer_text")}
          hint={fromSurveyStyle}
          resetLabel={useSurveyStyle}
          onReset={email.footer === null ? undefined : resetFooter}>
          {/* The editor's contenteditable takes its accessible name from this id. */}
          <span id={footerLabelId} className="sr-only">
            {t("workspace.settings.brand_kits.editor.email_footer_text")}
          </span>
          <Editor
            key={footerEditorKey}
            id={footerLabelId}
            disableLists
            excludedToolbarItems={FOOTER_EXCLUDED_TOOLBAR_ITEMS}
            isExternalUrlsAllowed
            getText={() => email.footer ?? ""}
            setText={(html) => set("footer", toFooterDraft(html))}
            firstRender={footerFirstRender}
            setFirstRender={setFooterFirstRender}
            characterLimit={BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH}
            onCharacterCountChange={onFooterCountChange}
          />
        </OverridableField>
        <Alert variant="info" size="small" alertRole="status">
          <AlertTitle>
            {showFormbricksBranding
              ? t("workspace.settings.brand_kits.editor.email_branding_shown")
              : t("workspace.settings.brand_kits.editor.email_branding_hidden")}
          </AlertTitle>
          <AlertButton asChild>
            <Link href={organizationSettingsPath(organizationId, "general")}>
              {t("workspace.look.formbricks_branding")}
            </Link>
          </AlertButton>
        </Alert>
      </StylePanel>
    </>
  );
};
