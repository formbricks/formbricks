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
import { previewSurvey } from "@/app/lib/templates";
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
import { ThemeStylingPreviewSurvey } from "@/modules/ui/components/theme-styling-preview-survey";
import type { TThemePreviewType } from "@/modules/ui/components/theme-styling-preview-survey/types";
import {
  BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH,
  type TBrandKitEmail,
  type TBrandKitEmailDraft,
} from "../../email-style";
import { useBrandKitEmailPreview } from "../../hooks/use-brand-kit-email-preview";
import { useBrandKit, useUpdateBrandKit } from "../../hooks/use-brand-kits";
import { brandKitBackgroundUpload } from "../../lib/api-client";
import { isSameFormStyling, toFormStyling } from "../../lib/editor-form";
import { INITIAL_OPEN_PANELS, type TStylePanelId, withPanelsOpen } from "../../lib/editor-panels";
import { getPreviewTypeAfterAppearanceChange, getStylingSurveyType } from "../../lib/editor-preview";
import {
  getBrandKitUpdateInput,
  getEmailStyleChange,
  mergeKitImages,
  settleDraft,
} from "../../lib/editor-save";
import type { TBrandKitEditorTab } from "../../lib/email-tab";
import type { TBrandKitUsage } from "../../lib/kit-errors";
import { type TBrandKitImages, getKitLinkPreview } from "../../lib/kit-images";
import { brandKitsSettingsPath } from "../../lib/routes";
import {
  BRAND_KIT_NAME_MAX_LENGTH,
  type TBrandKit,
  type TBrandKitAvailabilityInput,
  type TBrandKitLogoPlacement,
} from "../../types";
import { EmailPreviewColumn } from "./email-preview-column";
import { EmailTab, INITIAL_OPEN_EMAIL_PANELS, type TEmailPanelId } from "./email-tab";
import { hasUnsavedKitChanges, usePendingUploads } from "./kit-editor-state";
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
/** Two email styles are the same when a save would send none of their fields. */
const isSameEmail = (a: TBrandKitEmail, b: TBrandKitEmail) => getEmailStyleChange(a, b) === undefined;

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
  const [email, setEmail] = useState<TBrandKitEmail>(initialKit.email);
  // The footer's visible-text count, as its editor reports it; kept while the Email tab is not shown.
  const [footerLength, setFooterLength] = useState(0);
  const [activeTab, setActiveTab] = useState<TBrandKitEditorTab>(initialTab);
  const [appearance, setAppearance] = useState<TStylingAppearance>("light");
  const [previewType, setPreviewType] = useState<TThemePreviewType>("link");
  const [openPanels, setOpenPanels] = useState<ReadonlySet<TStylePanelId>>(INITIAL_OPEN_PANELS);
  const setPanelOpen = useCallback(
    (id: TStylePanelId, open: boolean) => setOpenPanels((current) => withPanelsOpen(current, [id], open)),
    []
  );
  const [openEmailPanels, setOpenEmailPanels] = useState(INITIAL_OPEN_EMAIL_PANELS);
  const setEmailPanelOpen = useCallback((id: TEmailPanelId, open: boolean) => {
    setOpenEmailPanels((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const [isLeaveDialogOpen, setIsLeaveDialogOpen] = useState(false);
  const { isUploading, setUploading } = usePendingUploads();

  // Decision 4: an uploaded background is filed under the kit, not the workspace the editor previews in.
  // The background card owns its upload state, so its pending state is tracked around the upload itself.
  const backgroundUpload = useMemo(() => {
    const upload = brandKitBackgroundUpload({ organizationId, brandKitId: kit.id });
    let inFlight = 0;
    return {
      ...upload,
      uploadFile: async (file: File) => {
        inFlight += 1;
        setUploading("background", true);
        try {
          return await upload.uploadFile(file);
        } finally {
          inFlight -= 1;
          setUploading("background", inFlight > 0);
        }
      },
    };
  }, [organizationId, kit.id, setUploading]);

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
    if (footerLength > BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH) {
      // The footer counter is already red; say why nothing is saved and show it.
      setActiveTab("email");
      setEmailPanelOpen("footer", true);
      toast.error(
        t("workspace.settings.brand_kits.name_too_long", { max: BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH })
      );
      return;
    }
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
      setEmail((current) => settleDraft(current, submitted.email, saved.email, isSameEmail));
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
  const styling = form.watch();
  // The Email tab's preview and test email render the unsaved draft: the survey look the email follows too.
  const emailDraft: TBrandKitEmailDraft = { styling, logo, email };
  const emailPreview = useBrandKitEmailPreview({
    organizationId,
    brandKitId: kit.id,
    draft: emailDraft,
    enabled: activeTab === "email",
  });
  const sampleSurvey = previewSurvey(name || kit.name, t);
  // What a link survey on this kit shows in the browser tab and when shared (the Link preview option).
  // The unsaved images, so a new upload shows at once.
  const linkPreview = getKitLinkPreview({
    images,
    // A kit has no survey title: the share card says where one goes. The sample survey keeps its name,
    // which the other previews show.
    surveyTitle: t("workspace.settings.brand_kits.editor.link_preview_sample_title"),
    brandColor: styling.brandColor?.light ?? undefined,
    isRemoveBrandingAllowed,
    publicDomain,
  });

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
                  onEmailChange={setEmail}
                  inherited={emailPreview.data?.inherited}
                  surveyLogo={logo}
                  isSurveyLogoHidden={!!styling.isLogoHidden}
                  uploadTarget={{ organizationId, brandKitId: kit.id }}
                  isStorageConfigured={isStorageConfigured}
                  onUploadingChange={setUploading}
                  showFormbricksBranding={showFormbricksBranding}
                  onFooterCountChange={setFooterLength}
                  openPanels={openEmailPanels}
                  setPanelOpen={setEmailPanelOpen}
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
                draft={emailDraft}
                preview={emailPreview}
              />
            ) : (
              <ThemeStylingPreviewSurvey
                fillContainer
                survey={sampleSurvey}
                browserTab={{ title: sampleSurvey.name, faviconUrl: linkPreview.faviconUrl }}
                linkPreview={{
                  card: {
                    ...linkPreview,
                    description: t("workspace.settings.brand_kits.editor.link_preview_sample_description"),
                  },
                  onSelect: () => setPreviewType("linkPreview"),
                }}
                workspace={{ ...previewWorkspace, styling, logo }}
                appearance={appearance}
                onAppearanceChange={handleAppearanceChange}
                customCss={previewCustomCss}
                logoPlacement={logoPlacement}
                previewType={previewType}
                setPreviewType={setPreviewType}
                publicDomain={publicDomain}
              />
            )}
          </div>
        </div>
      </div>
    </FormProvider>
  );
};
