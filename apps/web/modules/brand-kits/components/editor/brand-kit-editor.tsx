"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { MailIcon, PaintbrushIcon, SettingsIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { CUSTOM_CSS_NOTE_CODES } from "@formbricks/types/custom-css";
import {
  type TLogo,
  type TWorkspace,
  type TWorkspaceStyling,
  ZWorkspaceStyling,
} from "@formbricks/types/workspace";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useCustomCssValidation } from "@/modules/custom-css/components/hooks/use-custom-css-validation";
import {
  getCustomCssChangeKind,
  isSameCustomCss,
  normalizeCustomCssInput,
  toCustomCssDraft,
} from "@/modules/custom-css/components/lib/draft";
import { getCustomCssEditMode, getWorkspaceCssSaveStep } from "@/modules/custom-css/components/lib/edit-mode";
import { Alert, AlertTitle } from "@/modules/ui/components/alert";
import { AlertDialog } from "@/modules/ui/components/alert-dialog";
import { Button } from "@/modules/ui/components/button";
import { EditorMenuBar } from "@/modules/ui/components/editor-menu-bar";
import { EditorTabBar, type TEditorTabBarItem } from "@/modules/ui/components/editor-tab-bar";
import type { TThemePreviewType } from "@/modules/ui/components/theme-styling-preview-survey/types";
import { useBrandKitEmailTab } from "../../hooks/use-brand-kit-email-tab";
import { useBrandKit, useUpdateBrandKit } from "../../hooks/use-brand-kits";
import { isSameFormStyling, toFormStyling } from "../../lib/editor-form";
import { INITIAL_OPEN_PANELS, type TStylePanelId, withPanelsOpen } from "../../lib/editor-panels";
import { getPreviewTypeAfterAppearanceChange, getStylingSurveyType } from "../../lib/editor-preview";
import { getBrandKitUpdateInput, mergeKitImages, settleDraft } from "../../lib/editor-save";
import type { TBrandKitEditorTab } from "../../lib/email-tab";
import type { TBrandKitUsage } from "../../lib/kit-errors";
import type { TBrandKitImages } from "../../lib/kit-images";
import { brandKitsSettingsPath } from "../../lib/routes";
import {
  BRAND_KIT_NAME_MAX_LENGTH,
  type TBrandKit,
  type TBrandKitAvailabilityInput,
  type TBrandKitLogoPlacement,
} from "../../types";
import { EmailPreviewColumn } from "./email-preview-column";
import { EmailTab } from "./email-tab";
import { hasUnsavedKitChanges, useKitBackgroundUpload, usePendingUploads } from "./kit-editor-state";
import { KitSurveyPreview } from "./kit-survey-preview";
import { SettingsTab } from "./settings-tab";
import { StylingPanels } from "./styling-panels";

export interface BrandKitEditorProps {
  organizationId: string;
  initialKit: TBrandKit;
  /** A workspace of the organization the preview borrows its placement and branding from. */
  previewWorkspace: TWorkspace;
  /**
   * The workspace the preview and the CSS validation run in; see
   * `getBrandKitPreviewWorkspaceId`. The kit's images, its background included, are filed under the kit.
   */
  uploadWorkspaceId: string;
  colors: string[];
  isUnsplashConfigured: boolean;
  isStorageConfigured: boolean;
  publicDomain: string;
  /** Cloud: Scale (`custom-css`). Self-hosted: always. Removing CSS never needs it. */
  isCustomCssPlanAllowed: boolean;
  billingHref: string | null;
  /** `getRemoveBrandingPermission`: the kit's favicon and link preview image need it (ENG-7667). */
  isRemoveBrandingAllowed: boolean;
  isFormbricksCloud: boolean;
  /** Where the images' upgrade prompt leads: billing on Cloud, the licence request form self-hosted. */
  upgradeHref: string;
  /** The tab it opens on (`?tab=email` opens the Email tab). */
  initialTab: TBrandKitEditorTab;
  /** The signed-in user's address: the email preview's To row and where the test email goes. */
  userEmail: string;
  /** The organization shows "sent via Formbricks" in respondent emails (ADR 0097). */
  showFormbricksBranding: boolean;
}

const toAvailabilityDraft = (kit: TBrandKit): TBrandKitAvailabilityInput =>
  kit.availability === "all"
    ? { type: "all" }
    : { type: "workspaces", workspaceIds: kit.availableWorkspaceIds };

const toImages = ({ faviconUrl, linkPreviewImageUrl }: TBrandKitImages): TBrandKitImages => ({
  faviconUrl,
  linkPreviewImageUrl,
});

/**
 * The full-page kit editor, built like the survey editor: a header with the name and Save, the Style and
 * Settings tabs on the left, and the live preview with Link Survey / App Survey and sun/moon on the right.
 * A save applies to every survey using the kit, and the header says how many that is.
 */
export const BrandKitEditor = ({
  organizationId,
  initialKit,
  previewWorkspace,
  uploadWorkspaceId,
  colors,
  isUnsplashConfigured,
  isStorageConfigured,
  publicDomain,
  isCustomCssPlanAllowed,
  billingHref,
  isRemoveBrandingAllowed,
  isFormbricksCloud,
  upgradeHref,
  initialTab,
  userEmail,
  showFormbricksBranding,
}: Readonly<BrandKitEditorProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const { data: kit = initialKit } = useBrandKit({ organizationId, brandKitId: initialKit.id });
  const update = useUpdateBrandKit({ organizationId });
  // The kit version the drafts are based on. The query can refetch a newer version saved elsewhere; the
  // drafts never saw it, so the Save checks against this one and a newer kit answers `brand_kit_changed`.
  const [baseline, setBaseline] = useState(initialKit);

  const form = useForm<TWorkspaceStyling>({
    defaultValues: toFormStyling(initialKit.styling),
    resolver: zodResolver(ZWorkspaceStyling),
  });
  const [name, setName] = useState(initialKit.name);
  const [logo, setLogo] = useState<TLogo | null>(initialKit.logo);
  const [logoPlacement, setLogoPlacement] = useState<TBrandKitLogoPlacement>(initialKit.logoPlacement);
  const [images, setImages] = useState<TBrandKitImages>(() => toImages(initialKit));
  const [cssDraft, setCssDraft] = useState(() => toCustomCssDraft(initialKit.customCss));
  const [availability, setAvailability] = useState(() => toAvailabilityDraft(initialKit));
  const [availabilityInUse, setAvailabilityInUse] = useState<TBrandKitUsage | null>(null);
  const [activeTab, setActiveTab] = useState<TBrandKitEditorTab>(initialTab);
  const [appearance, setAppearance] = useState<TStylingAppearance>("light");
  const [previewType, setPreviewType] = useState<TThemePreviewType>("link");
  const [openPanels, setOpenPanels] = useState<ReadonlySet<TStylePanelId>>(INITIAL_OPEN_PANELS);
  const setPanelOpen = useCallback(
    (id: TStylePanelId, open: boolean) => setOpenPanels((current) => withPanelsOpen(current, [id], open)),
    []
  );
  const watchedStyling = form.watch();
  const emailTab = useBrandKitEmailTab({
    organizationId,
    brandKitId: initialKit.id,
    initialEmail: initialKit.email,
    styling: watchedStyling,
    logo,
    isShown: activeTab === "email",
    show: () => setActiveTab("email"),
  });
  const { email } = emailTab;

  const [isLeaveDialogOpen, setIsLeaveDialogOpen] = useState(false);
  const { isUploading, setUploading } = usePendingUploads();

  const backgroundUpload = useKitBackgroundUpload({ organizationId, brandKitId: kit.id, setUploading });

  const cssValidation = useCustomCssValidation({
    workspaceId: uploadWorkspaceId,
    scope: "workspace",
    draft: cssDraft,
    enabled: true,
  });
  const cssMode = getCustomCssEditMode({ canEdit: true, planAllowed: isCustomCssPlanAllowed });
  const previewCustomCss = useMemo(
    () => ({ workspace: cssValidation.previewCss }),
    [cssValidation.previewCss]
  );

  // One switch: the Light / Dark selector in Colors and text is the preview's sun/moon. Only app surveys
  // render dark, so Dark previews the app survey; the link preview has no dark version and stays.
  const handleAppearanceChange = (next: TStylingAppearance) => {
    setAppearance(next);
    setPreviewType((current) => getPreviewTypeAfterAppearanceChange(current, next));
  };

  /** Nothing was saved: say why, and for a narrowing still in use, what uses it. */
  const handleSaveError = (error: unknown) => {
    if (error instanceof V3ApiError && error.code === "brand_kit_availability_in_use") {
      // The Settings tab lists what the removed workspaces still use.
      setAvailabilityInUse(error.details as TBrandKitUsage);
      setActiveTab("settings");
      toast.error(t("workspace.settings.brand_kits.editor.availability_in_use_toast"));
      return;
    }
    if (error instanceof V3ApiError && error.code === "brand_kit_changed") {
      // Someone else saved the kit since it was loaded.
      toast.error(t("workspace.settings.brand_kits.editor.changed_elsewhere"));
      return;
    }
    toast.error(getV3ApiErrorMessage(error, t("workspace.settings.brand_kits.editor.save_failed")));
  };

  const save = form.handleSubmit(async (styling) => {
    // The form's own values as submitted. `styling` is the schema's parsed copy, with its keys in another
    // order, so the settle check below compares the form against this snapshot, never against `styling`.
    const submittedStyling = structuredClone(form.getValues());
    const cssChange = getCustomCssChangeKind(baseline.customCss, cssDraft);
    const cssStep = getWorkspaceCssSaveStep({
      mode: cssMode,
      changeKind: cssChange,
      status: cssValidation.status,
    });
    // The footer counter is already red; say why nothing is saved and show it.
    if (emailTab.blocksSave()) return;
    if (cssStep === "block") {
      setPanelOpen("customCss", true);
      toast.error(t("workspace.custom_css.fix_errors_before_saving_workspace"));
      return;
    }
    const submitted = { name, logo, logoPlacement, images, cssDraft, availability, email };
    const input = getBrandKitUpdateInput(
      baseline,
      { styling, name, logo, logoPlacement, images, availability, email },
      cssStep === "submit" ? normalizeCustomCssInput(cssDraft) : undefined
    );
    try {
      const { kit: saved, customCssWarnings } = await update.mutateAsync({ brandKitId: baseline.id, input });
      setBaseline(saved);
      // A draft edited while the save was pending keeps the edit; the others take what was saved.
      if (isSameFormStyling(form.getValues(), submittedStyling)) form.reset(toFormStyling(saved.styling));
      setName((current) => settleDraft(current, submitted.name, saved.name));
      setLogo((current) => settleDraft(current, submitted.logo, saved.logo));
      setLogoPlacement((current) => settleDraft(current, submitted.logoPlacement, saved.logoPlacement));
      setImages((current) => settleDraft(current, submitted.images, toImages(saved)));
      setCssDraft((current) =>
        settleDraft(current, submitted.cssDraft, toCustomCssDraft(saved.customCss), isSameCustomCss)
      );
      setAvailability((current) => settleDraft(current, submitted.availability, toAvailabilityDraft(saved)));
      emailTab.settleSaved(submitted.email, saved.email);
      setAvailabilityInUse(null);
      const removed = customCssWarnings.filter((warning) => !CUSTOM_CSS_NOTE_CODES.has(warning.code)).length;
      toast.success(
        removed > 0
          ? t("workspace.custom_css.saved_with_warnings", { count: removed })
          : t("workspace.settings.brand_kits.editor.saved", {
              total: saved.surveyCount + saved.workflowCount,
              surveyCount: saved.surveyCount,
              workflowCount: saved.workflowCount,
            })
      );
    } catch (error) {
      handleSaveError(error);
    }
  });

  const hasUnsavedChanges =
    form.formState.isDirty ||
    hasUnsavedKitChanges(baseline, { name, logo, logoPlacement, images, availability, email }, cssDraft);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    // Browsers show their own leave prompt; preventDefault is all it takes, and a custom message is ignored.
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsavedChanges]);

  const backHref = brandKitsSettingsPath(organizationId);
  const handleBack = () => {
    if (hasUnsavedChanges) setIsLeaveDialogOpen(true);
    else router.push(backHref);
  };

  const tabs: TEditorTabBarItem<TBrandKitEditorTab>[] = [
    {
      id: "style",
      label: t("workspace.settings.brand_kits.editor.style"),
      icon: <PaintbrushIcon className="size-5" />,
    },
    { id: "email", label: t("common.email"), icon: <MailIcon className="size-5" /> },
    { id: "settings", label: t("common.settings"), icon: <SettingsIcon className="size-5" /> },
  ];
  return (
    <FormProvider {...form}>
      <div className="flex h-full flex-col">
        <EditorMenuBar
          back={{ onClick: handleBack }}
          prefix={t("workspace.settings.brand_kits.title")}
          nameInputProps={{
            value: name,
            onChange: (event) => setName(event.target.value),
            "aria-label": t("workspace.settings.brand_kits.editor.name_label"),
            maxLength: BRAND_KIT_NAME_MAX_LENGTH,
          }}>
          {kit.surveyCount + kit.workflowCount > 0 && (
            <Alert variant="warning" size="small" className="w-auto" alertRole="status">
              <AlertTitle>
                {t("workspace.settings.brand_kits.editor.save_applies", {
                  surveyCount: kit.surveyCount,
                  workflowCount: kit.workflowCount,
                })}
              </AlertTitle>
            </Alert>
          )}
          <Button
            size="sm"
            onClick={() => void save()}
            loading={update.isPending}
            disabled={
              update.isPending ||
              isUploading ||
              name.trim() === "" ||
              (availability.type === "workspaces" && availability.workspaceIds.length === 0)
            }>
            {t("common.save")}
          </Button>
        </EditorMenuBar>
        <AlertDialog
          open={isLeaveDialogOpen}
          setOpen={setIsLeaveDialogOpen}
          headerText={t("workspace.settings.brand_kits.editor.unsaved_changes_title")}
          mainText={t("workspace.settings.brand_kits.editor.unsaved_changes_warning")}
          confirmBtnLabel={t("workspace.settings.brand_kits.editor.keep_editing")}
          declineBtnLabel={t("common.discard")}
          declineBtnVariant="destructive"
          onDecline={() => {
            setIsLeaveDialogOpen(false);
            router.push(backHref);
          }}
        />

        <div className="flex min-h-0 flex-1">
          <div className="flex w-full shrink-0 flex-col border-r border-slate-200 bg-white lg:w-1/2">
            <EditorTabBar
              tabs={tabs}
              activeId={activeTab}
              onChange={setActiveTab}
              className="shrink-0 border-slate-200"
              aria-label={t("workspace.settings.brand_kits.editor.sections")}
            />
            {/* `relative`: absolutely positioned content (sr-only text) stays inside the scroll box. */}
            <div className="relative min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50 p-5">
              {activeTab === "email" && (
                <EmailTab
                  organizationId={organizationId}
                  email={email}
                  onEmailChange={emailTab.setEmail}
                  inherited={emailTab.rendered?.inherited}
                  surveyLogo={logo}
                  isSurveyLogoHidden={!!watchedStyling.isLogoHidden}
                  uploadTarget={{ organizationId, brandKitId: kit.id }}
                  isStorageConfigured={isStorageConfigured}
                  onUploadingChange={setUploading}
                  showFormbricksBranding={showFormbricksBranding}
                  onFooterCountChange={emailTab.setFooterLength}
                  openPanels={emailTab.openPanels}
                  setPanelOpen={emailTab.setPanelOpen}
                />
              )}
              {activeTab === "style" && (
                <StylingPanels
                  mode="kit"
                  form={form}
                  logo={logo}
                  onLogoChange={setLogo}
                  logoPlacement={logoPlacement}
                  onLogoPlacementChange={setLogoPlacement}
                  customCss={{
                    draft: cssDraft,
                    setDraft: setCssDraft,
                    validation: cssValidation,
                    mode: cssMode,
                    billingHref,
                    hasSavedCss: baseline.customCss !== null,
                  }}
                  appearance={appearance}
                  onAppearanceChange={handleAppearanceChange}
                  surveyType={getStylingSurveyType(previewType)}
                  openPanels={openPanels}
                  setPanelOpen={setPanelOpen}
                  uploadWorkspaceId={uploadWorkspaceId}
                  backgroundUpload={backgroundUpload}
                  colors={colors}
                  isUnsplashConfigured={isUnsplashConfigured}
                  isStorageConfigured={isStorageConfigured}
                  kitImages={{
                    images,
                    onChange: (change) => setImages((current) => mergeKitImages(current, change)),
                    uploadTarget: { organizationId, brandKitId: kit.id },
                    isStorageConfigured,
                    isRemoveBrandingAllowed,
                    isFormbricksCloud,
                    upgradeHref,
                    onUploadingChange: setUploading,
                  }}
                />
              )}
              {activeTab === "settings" && (
                <SettingsTab
                  organizationId={organizationId}
                  kit={kit}
                  form={form}
                  availability={availability}
                  onAvailabilityChange={setAvailability}
                  availabilityInUse={availabilityInUse}
                />
              )}
            </div>
          </div>

          <div className="hidden min-w-0 flex-1 bg-slate-100/70 p-4 lg:block">
            {activeTab === "email" ? (
              <EmailPreviewColumn
                organizationId={organizationId}
                brandKitId={kit.id}
                userEmail={userEmail}
                draft={emailTab.draft}
                preview={emailTab.preview}
                rendered={emailTab.rendered}
              />
            ) : (
              <KitSurveyPreview
                surveyName={name || kit.name}
                styling={watchedStyling}
                logo={logo}
                logoPlacement={logoPlacement}
                images={images}
                previewWorkspace={previewWorkspace}
                appearance={appearance}
                onAppearanceChange={handleAppearanceChange}
                customCss={previewCustomCss}
                previewType={previewType}
                setPreviewType={setPreviewType}
                publicDomain={publicDomain}
                isRemoveBrandingAllowed={isRemoveBrandingAllowed}
              />
            )}
          </div>
        </div>
      </div>
    </FormProvider>
  );
};
