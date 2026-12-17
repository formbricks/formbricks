"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  LanguagesIcon,
  type LucideIcon,
  PaintbrushIcon,
  SettingsIcon,
  TypeIcon,
  ZapIcon,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { DEFAULT_CREATIVE_STYLE } from "@formbricks/creatives";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { cn } from "@/lib/cn";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useWorkspaceBrandKits } from "@/modules/brand-kits/hooks/use-workspace-brand-kits";
import type { TBrandKitLook } from "@/modules/brand-kits/lib/kit-look";
import { useCustomCssValidation } from "@/modules/custom-css/components/hooks/use-custom-css-validation";
import { toCustomCssDraft } from "@/modules/custom-css/components/lib/draft";
import { workspaceSettingsPath } from "@/modules/settings/lib/routes";
import { actionToast } from "@/modules/ui/components/action-toast";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useBeforeUnloadPrompt } from "@/modules/ui/hooks/use-before-unload-prompt";
import { useCreativeResource, useUpdateCreative } from "../../hooks/use-creative-editor";
import { useCreativeStatusChange } from "../../hooks/use-creative-status-change";
import { useCreativeWarningText } from "../../hooks/use-creative-warning-text";
import type { TDestinationSurveyOption } from "../../lib/destination-options";
import {
  destinationSurveyBrandKitQuery,
  destinationSurveyLanguagesQuery,
} from "../../lib/destination-survey-api";
import {
  type TCreativeEditorForm,
  type TCreativeResource,
  type TCreativeSaveIntent,
  buildCreativePatch,
  stopsOpeningSurvey,
  toCreativeEditorForm,
} from "../../lib/editor-form";
import {
  PUBLISH_ISSUE_PANELS,
  type TEditorPanelId,
  getInitialOpenPanels,
  getInvalidParamPanel,
  withPanelsOpen,
} from "../../lib/editor-panels";
import { getOpenedSurveyName, surveyLeftUnopenedQuery } from "../../lib/last-opener-check";
import { getCreativesPath } from "../../lib/paths";
import { getPopupHeldSurveyId } from "../../lib/popup";
import { toPreviewView } from "../../lib/preview-view";
import {
  PUBLISH_ISSUE_TABS,
  type TCreativeEditorTab,
  type TPublishIssue,
  getInvalidParamTab,
  getPublishIssues,
  getSaveIssues,
} from "../../lib/publish-check";
import { keepSaveFromGoingLive, toSurveyStates } from "../../lib/save-status";
import { CREATIVE_CSS_SCOPE, getCreativeStyle } from "../../lib/style";
import {
  type TCreativeDevice,
  type TCreativeStylingForm,
  toStyleSource,
  withTheme,
} from "../../lib/styling-form";
import { canChangeCreativeStatus } from "../../lib/summary";
import { CreativeTypeIcon } from "../creative-icons";
import { CreativeStatusPill } from "../creative-status-pill";
import { LastOpenerConfirmationModal } from "../last-opener-confirmation-modal";
import { CreativeStatusAction } from "../summary/creative-status-action";
import { ContentTab } from "./content-tab";
import { CreativePreview } from "./creative-preview";
import type { TCreativeCustomCssConfig } from "./custom-css-panel";
import { EditorPanelsProvider } from "./editor-primitives";
import { LanguageTab } from "./language-tab";
import type { TPopupContentContext } from "./popup/popup-content";
import { SettingsTab, type TCreativeActionOption } from "./settings-tab";
import { StylingTab } from "./styling-tab";

/** The survey editor's icons for the tabs both editors have (Language, Styling, Settings). */
const TAB_ICONS: Record<TCreativeEditorTab, LucideIcon> = {
  content: TypeIcon,
  language: LanguagesIcon,
  styling: PaintbrushIcon,
  settings: SettingsIcon,
};

/**
 * The look the visitor gets, computed as the server computes it for the environment payload, and the
 * workspace look the Styling tab's fields fall back to. A Pop-up's look comes from its brand kit and has no
 * Styling tab yet, so it takes the defaults.
 */
const getEditorStyles = (
  styling: TCreativeStylingForm | null,
  kitStyling: TWorkspaceStyling,
  previewCss: Parameters<typeof getCreativeStyle>[2]
) =>
  styling
    ? {
        style: getCreativeStyle(toStyleSource(styling), kitStyling, previewCss),
        workspaceStyle: getCreativeStyle(
          toStyleSource(withTheme(styling, { customStyles: false })),
          kitStyling
        ),
      }
    : { style: DEFAULT_CREATIVE_STYLE, workspaceStyle: DEFAULT_CREATIVE_STYLE };

/** What a Pop-up's Content tab needs beyond the form; read for Pop-ups only. */
const usePopupContentContext = ({
  workspaceId,
  form,
  creative,
  isStorageConfigured,
}: {
  workspaceId: string;
  form: TCreativeEditorForm;
  creative: TCreativeResource;
  isStorageConfigured: boolean;
}): TPopupContentContext => {
  // The Pop-up's kit, for the warning on an Image that shows the kit's logo when the kit has none.
  const brandKitId = form.styling.type === "popup" ? (form.styling.brandKitId ?? null) : null;
  const { data: brandKits } = useWorkspaceBrandKits({ workspaceId, enabled: brandKitId !== null });
  const brandKit = brandKits?.find((kit) => kit.id === brandKitId);
  return {
    isStorageConfigured,
    brandKitLogoUrl: brandKit ? (brandKit.logo?.url ?? null) : undefined,
    storedHeldSurveyId: creative.type === "popup" ? getPopupHeldSurveyId(creative.content) : null,
  };
};

/** Whether the form would change the stored creative if saved now. */
const hasUnsavedChanges = (form: TCreativeEditorForm, creative: TCreativeResource): boolean =>
  JSON.stringify(buildCreativePatch(form, creative, "save")) !==
  JSON.stringify(buildCreativePatch(toCreativeEditorForm(creative), creative, "save"));

export const CreativeEditor = ({
  workspaceId,
  siteName,
  initialCreative,
  linkedSurvey,
  actionOptions,
  defaultKitStyling,
  linkedSurveyBrandKit,
  customCss,
  workspaceLanguageCodes,
  isStorageConfigured,
  isReadOnly,
}: Readonly<{
  workspaceId: string;
  siteName: string;
  initialCreative: TCreativeResource;
  /** The survey the creative opens, read with it; the picker searches for any other. */
  linkedSurvey: TDestinationSurveyOption | null;
  /** The workspace's actions, for Show on: When an action fires. */
  actionOptions: TCreativeActionOption[];
  /**
   * The Workspace default kit's styling: what a creative that opens no survey starts from. One that opens a
   * survey starts from that survey's kit, never from the survey's own styling (ENG-7665).
   */
  defaultKitStyling: TWorkspaceStyling;
  /** The kit of the survey the creative opens on load, read with it, so the preview starts in its look. */
  linkedSurveyBrandKit: TBrandKitLook | null;
  customCss: TCreativeCustomCssConfig;
  /** The workspace's languages the Language tab offers (ENG-4003). */
  workspaceLanguageCodes: string[];
  /** Whether uploads can be stored: a Pop-up's images and Section photos. */
  isStorageConfigured: boolean;
  /** A member who can only read: everything shows, nothing saves (as for an archived creative). */
  isReadOnly: boolean;
}>) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const toWarningText = useCreativeWarningText();
  const nameRef = useRef<HTMLInputElement>(null);
  const { data: creative } = useCreativeResource(initialCreative);
  const updateCreative = useUpdateCreative(initialCreative.id);
  const statusChange = useCreativeStatusChange(initialCreative.id);
  const [form, setForm] = useState(() => toCreativeEditorForm(initialCreative));
  // Every Destination survey the editor has seen: the one the creative opened on load and each one
  // picked since (the form keeps only the id), so the Save rule reads both sides of a relink.
  const [knownSurveys, setKnownSurveys] = useState<ReadonlyMap<string, TDestinationSurveyOption>>(
    () => new Map(linkedSurvey ? [[linkedSurvey.id, linkedSurvey]] : [])
  );
  const [activeTab, setActiveTab] = useState<TCreativeEditorTab>("content");
  // The folding panels that are open, kept here so they stay open across tab switches.
  const [openPanels, setOpenPanels] = useState(() => getInitialOpenPanels(form.styling));
  const setPanelsOpen = useCallback(
    (ids: readonly TEditorPanelId[], open: boolean) =>
      setOpenPanels((current) => withPanelsOpen(current, ids, open)),
    []
  );
  const [device, setDevice] = useState<TCreativeDevice>("desktop");
  const [appearance, setAppearance] = useState<TStylingAppearance>("light");
  // A Pop-up's look is drawn from its brand kit; its own styling comes with its Styling tab.
  const creativeStyling = form.styling.type === "popup" ? null : form.styling;
  const cssValidation = useCustomCssValidation({
    workspaceId,
    scope: CREATIVE_CSS_SCOPE,
    creativeType: creativeStyling?.type,
    draft: toCustomCssDraft(creativeStyling?.theme.customCss),
    enabled: creativeStyling?.theme.customStyles ?? false,
  });
  const popupContext = usePopupContentContext({ workspaceId, form, creative, isStorageConfigured });
  // The action that last flagged something, so the flags follow the edits that fix them.
  const [flaggedBy, setFlaggedBy] = useState<TCreativeSaveIntent | null>(null);
  // The tab holding a field the server refused, until the next attempt.
  const [serverIssueTab, setServerIssueTab] = useState<TCreativeEditorTab | null>(null);
  const [pendingIntent, setPendingIntent] = useState<TCreativeSaveIntent | null>(null);
  // A save waiting for "Save anyway": it would leave the linked survey with nothing that opens it.
  const [relinkWarningIntent, setRelinkWarningIntent] = useState<TCreativeSaveIntent | null>(null);

  const isDraft = creative.status === "draft";
  const isArchived = creative.archivedAt !== null;
  const canSave = !isArchived && !isReadOnly;
  // A linked survey that can no longer be a Destination stays picked but blocks Publish (it is flagged).
  const notAllowedSurveyIds = [...knownSurveys.values()]
    .filter((option) => option.notAllowed)
    .map(({ id }) => id);
  const getIssues = (intent: TCreativeSaveIntent): TPublishIssue[] =>
    intent === "publish"
      ? getPublishIssues(form, { notAllowedSurveyIds })
      : getSaveIssues(form, { published: !isDraft });
  const issues = flaggedBy ? getIssues(flaggedBy) : [];
  const tabsWithIssues = new Set([...issues.map((issue) => PUBLISH_ISSUE_TABS[issue]), serverIssueTab]);
  const linkedSurveyId = creative.destination?.type === "survey" ? creative.destination.surveyId : null;
  const pickedSurveyId = form.destination.type === "survey" ? form.destination.surveyId : null;
  // Its languages are read on their own, for the language warning (ENG-4003); unknown until then.
  const { data: pickedSurveyLanguages } = useQuery({
    ...destinationSurveyLanguagesQuery(pickedSurveyId ?? ""),
    enabled: pickedSurveyId !== null,
  });
  // The Destination survey's kit gives the defaults, read live, so picking another survey changes them;
  // until it loads, and with a link or no Destination, the Workspace default kit does (ENG-7665).
  const { data: pickedSurveyBrandKit } = useQuery({
    ...destinationSurveyBrandKitQuery(pickedSurveyId ?? ""),
    enabled: pickedSurveyId !== null,
    initialData:
      pickedSurveyId !== null && pickedSurveyId === linkedSurvey?.id
        ? (linkedSurveyBrandKit ?? undefined)
        : undefined,
  });
  const kitStyling = (pickedSurveyId ? pickedSurveyBrandKit?.styling : undefined) ?? defaultKitStyling;
  const knownPickedSurvey = pickedSurveyId ? (knownSurveys.get(pickedSurveyId) ?? null) : null;
  const pickedSurvey =
    knownPickedSurvey && pickedSurveyLanguages
      ? { ...knownPickedSurvey, languages: pickedSurveyLanguages }
      : knownPickedSurvey;
  const pickedSurveyName = pickedSurvey?.name ?? null;

  useBeforeUnloadPrompt(() => hasUnsavedChanges(form, creative), { enabled: canSave });

  const tabLabels: Record<TCreativeEditorTab, string> = {
    content: t("workspace.creatives.editor.tab_content"),
    language: t("common.language"),
    styling: t("common.styling"),
    settings: t("common.settings"),
  };
  const issueMessages: Record<TPublishIssue, string> = {
    name_missing: t("workspace.creatives.editor.issue_name_missing"),
    label_missing: t("workspace.creatives.editor.issue_label_missing"),
    message_missing: t("workspace.creatives.editor.issue_message_missing"),
    button_label_missing: t("workspace.creatives.editor.issue_button_label_missing"),
    survey_missing: t("workspace.creatives.editor.issue_survey_missing"),
    survey_not_allowed: t("workspace.creatives.editor.survey_not_allowed_note"),
    link_invalid: t("workspace.creatives.editor.issue_link_invalid"),
    action_missing: t("workspace.creatives.editor.issue_action_missing"),
    condition_incomplete: t("workspace.creatives.editor.issue_condition_incomplete"),
    end_before_start: t("workspace.creatives.editor.end_before_start"),
    popup_content_missing: t("workspace.creatives.popup.issue_content_missing"),
    popup_name_missing: t("workspace.creatives.popup.issue_name_missing"),
    popup_survey_missing: t("workspace.creatives.popup.issue_survey_missing"),
    popup_image_missing: t("workspace.creatives.popup.issue_image_missing"),
    popup_button_label_missing: t("workspace.creatives.popup.issue_button_label_missing"),
  };

  const goTo = (tab: TCreativeEditorTab | null) => {
    if (tab) setActiveTab(tab);
    else nameRef.current?.focus();
  };

  // Takes the author to the first problem; returns whether there was one.
  const flag = (intent: TCreativeSaveIntent, found: TPublishIssue[]): boolean => {
    setFlaggedBy(found.length > 0 ? intent : null);
    if (found.length === 0) return false;
    const [first] = found;
    goTo(PUBLISH_ISSUE_TABS[first]);
    // A folded panel holding a flagged field opens, so the field is in view.
    setPanelsOpen(
      found.flatMap((issue) => PUBLISH_ISSUE_PANELS[issue] ?? []),
      true
    );
    toast.error(issueMessages[first]);
    return true;
  };

  // Someone else saved it (or its status changed) since this editor loaded it: the save would overwrite
  // what they did, so the server refused it. Reloading shows theirs; the edits here are lost.
  const toastChangedSinceOpened = () =>
    actionToast.error(t("workspace.creatives.editor.changed_since_opened"), {
      id: "creative-changed-since-opened",
      duration: Infinity,
      action: { label: t("common.reload_page"), onClick: () => globalThis.location.reload() },
    });

  const onSaveError = (error: Error) => {
    if (error instanceof V3ApiError && error.status === 409 && error.code === "conflict") {
      toastChangedSinceOpened();
      return;
    }
    const refused = error instanceof V3ApiError ? error.invalid_params?.[0] : undefined;
    if (refused) {
      const tab = getInvalidParamTab(refused.name);
      setServerIssueTab(tab);
      if (tab || refused.name === "name") goTo(tab);
      const panel = getInvalidParamPanel(refused.name);
      if (panel) setPanelsOpen([panel], true);
    }
    toast.error(
      refused?.reason ?? getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))
    );
  };

  // The save paused it rather than take it live; going live is the author's own step.
  const toastKeptPaused = () =>
    actionToast.success(t("workspace.creatives.editor.toast_saved_kept_paused"), {
      duration: 10000,
      action: {
        label: t("workspace.creatives.status_action_resume"),
        onClick: () => statusChange.changeStatus("inProgress"),
      },
    });

  const onSaved = (intent: TCreativeSaveIntent, saved: TCreativeResource, keptPaused: boolean) => {
    if (keptPaused) {
      toastKeptPaused();
      return;
    }
    if (intent === "save") {
      toast.success(t("workspace.creatives.editor.toast_saved"));
      return;
    }
    const toasts: Partial<Record<TCreativeResource["displayStatus"], string>> = {
      active: t("workspace.creatives.editor.toast_live", { name: saved.name }),
      scheduled: t("workspace.creatives.editor.toast_scheduled", { name: saved.name }),
    };
    toast.success(
      toasts[saved.displayStatus] ?? t("workspace.creatives.editor.toast_published", { name: saved.name })
    );
  };

  const submit = async (intent: TCreativeSaveIntent, { confirmed = false } = {}) => {
    if (flag(intent, getIssues(intent))) return;
    // A Save never takes it live by itself (`save-status.ts`); Publish is the author going live.
    const { body, keptPaused } = keepSaveFromGoingLive(creative, buildCreativePatch(form, creative, intent), {
      surveys: toSurveyStates([...knownSurveys.values()]),
      // oxlint-disable-next-line react/purity -- submit() runs from click/confirm handlers, never during render
      now: new Date(),
    });
    // A relink that leaves a live app survey nothing opens asks first; the save is allowed anyway.
    if (!confirmed && creative.archivedAt === null && stopsOpeningSurvey(creative, body)) {
      setPendingIntent(intent);
      const leavesSurveyUnopened = await queryClient.fetchQuery(
        surveyLeftUnopenedQuery(workspaceId, creative)
      );
      setPendingIntent(null);
      if (leavesSurveyUnopened) {
        setRelinkWarningIntent(intent);
        return;
      }
    }
    setRelinkWarningIntent(null);
    setServerIssueTab(null);
    setPendingIntent(intent);
    // Refused (409) if the creative changed since this editor last read it, rather than overwriting that.
    updateCreative.mutate(
      { ...body, expectedUpdatedAt: creative.updatedAt },
      {
        onSuccess: (saved) => onSaved(intent, saved, keptPaused),
        onError: onSaveError,
        onSettled: () => setPendingIntent(null),
      }
    );
  };

  const { style, workspaceStyle } = getEditorStyles(creativeStyling, kitStyling, cssValidation.previewCss);

  // On a site a press opens the Destination; here it says what it would open.
  const onPreviewActivate = () => {
    const { destination } = form;
    const url = destination.type === "link" ? destination.url.trim() : "";
    if (destination.type === "survey" && pickedSurveyName) {
      toast(t("workspace.creatives.editor.preview_opens_survey", { name: pickedSurveyName }));
    } else if (url) {
      toast(t("workspace.creatives.editor.preview_opens_link", { url }));
    } else {
      toast(t("workspace.creatives.editor.preview_no_action"));
    }
  };

  const isSaving = updateCreative.isPending;
  // One write at a time: a save decides on the status the menu may be changing.
  const isBusy = isSaving || statusChange.isPending;
  // Like the summary: a published creative gets a status button; a Draft goes live with Publish.
  const canChangeStatus = canChangeCreativeStatus(creative, isReadOnly);
  const displayState = { status: creative.displayStatus, reason: creative.displayStatusReason };

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4">
        <TooltipRenderer tooltipContent={t("common.back")}>
          <Button variant="ghost" size="icon" className="size-8 shrink-0 text-slate-600" asChild>
            <Link href={getCreativesPath(workspaceId)} aria-label={t("common.back")}>
              <ArrowLeftIcon />
            </Link>
          </Button>
        </TooltipRenderer>
        <div className="flex min-w-0 items-center gap-1">
          <CreativeTypeIcon type={creative.type} />
          <input
            ref={nameRef}
            value={form.name}
            onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
            placeholder={t("workspace.creatives.untitled_creative")}
            aria-label={t("workspace.creatives.editor.name_label")}
            aria-invalid={issues.includes("name_missing") || undefined}
            maxLength={255}
            className="h-9 w-56 min-w-0 rounded-md border border-transparent px-2 text-base font-semibold text-slate-900 transition-colors outline-none placeholder:font-normal placeholder:text-slate-400 hover:border-slate-200 focus:border-slate-300 aria-invalid:border-red-400 lg:w-72"
          />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <CreativeStatusPill state={displayState} size="normal" />
          {canChangeStatus && (
            <CreativeStatusAction
              creative={creative}
              disabled={isBusy}
              loading={statusChange.isPending}
              size="sm"
              onChange={statusChange.changeStatus}
            />
          )}
          {isDraft ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void submit("save")}
                disabled={!canSave || isBusy}
                loading={pendingIntent === "save"}>
                {t("common.save")}
              </Button>
              <Button
                size="sm"
                onClick={() => void submit("publish")}
                disabled={!canSave || isBusy}
                loading={pendingIntent === "publish"}>
                <ZapIcon />
                {t("workspace.creatives.editor.publish")}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              onClick={() => void submit("save")}
              disabled={!canSave || isBusy}
              loading={isSaving}>
              {t("common.save")}
            </Button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="flex w-full shrink-0 flex-col border-r border-slate-200 bg-white lg:w-[30rem] xl:w-[34rem]">
          <nav
            className="flex h-12 shrink-0 items-stretch gap-1 overflow-x-auto border-b border-slate-200 px-3"
            aria-label={t("workspace.creatives.editor.sections")}>
            {(Object.keys(TAB_ICONS) as TCreativeEditorTab[]).map((tab) => {
              const Icon = TAB_ICONS[tab];
              const isActive = tab === activeTab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-2 border-b-2 px-3 text-sm font-medium whitespace-nowrap transition-colors",
                    isActive
                      ? "border-brand-dark text-slate-900"
                      : "border-transparent text-slate-500 hover:text-slate-700"
                  )}>
                  <Icon className="size-4" aria-hidden="true" />
                  {tabLabels[tab]}
                  {tabsWithIssues.has(tab) && (
                    <span className="size-1.5 rounded-full bg-red-500" aria-label={t("common.error")} />
                  )}
                </button>
              );
            })}
          </nav>
          {/*
            `relative`: the scroll box must be the containing block of absolutely positioned content
            (`sr-only` text, hidden form inputs). Otherwise that content is placed against the page
            instead, below the fold, and makes the document itself scroll: the editor then slid up
            out of view while the form was scrolled.
          */}
          <div className="relative min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50 p-5">
            {/* What the saved creative needs (`warnings[]`), whichever tab fixes it. */}
            {creative.warnings.length > 0 && (
              <Alert variant="warning" size="small" alertRole="status">
                <AlertDescription>
                  <ul className="space-y-1">
                    {creative.warnings.map((warning) => (
                      <li key={warning.code}>{toWarningText(warning)}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            {(isArchived || isReadOnly) && (
              <Alert variant="info" size="small" alertRole="status">
                <AlertDescription>
                  {isArchived
                    ? t("workspace.creatives.editor.archived_read_only")
                    : t("workspace.creatives.editor.member_read_only")}
                </AlertDescription>
              </Alert>
            )}
            <EditorPanelsProvider openPanels={openPanels} setPanelsOpen={setPanelsOpen}>
              {activeTab === "content" && (
                <ContentTab
                  form={form}
                  setForm={setForm}
                  surveyPicker={{
                    workspaceId,
                    pickedSurvey,
                    linkedSurvey: linkedSurveyId ? (knownSurveys.get(linkedSurveyId) ?? null) : null,
                    getKnownSurvey: (surveyId) => knownSurveys.get(surveyId) ?? null,
                    onPickSurvey: (survey) =>
                      setKnownSurveys((current) => new Map(current).set(survey.id, survey)),
                  }}
                  issues={issues}
                  popup={popupContext}
                />
              )}
              {activeTab === "language" && (
                <LanguageTab
                  workspaceId={workspaceId}
                  form={form}
                  setForm={setForm}
                  workspaceLanguageCodes={workspaceLanguageCodes}
                  survey={pickedSurvey}
                />
              )}
              {activeTab === "styling" && creativeStyling && (
                <StylingTab
                  styling={creativeStyling}
                  onChange={(styling) => setForm((current) => ({ ...current, styling }))}
                  style={style}
                  workspaceStyle={workspaceStyle}
                  device={device}
                  onDeviceChange={setDevice}
                  appearance={appearance}
                  onAppearanceChange={setAppearance}
                  customCss={{ config: customCss, validation: cssValidation }}
                />
              )}
              {activeTab === "settings" && (
                <SettingsTab
                  distribution={form.distribution}
                  onDistributionChange={(distribution) =>
                    setForm((current) => ({ ...current, distribution }))
                  }
                  schedule={form.schedule}
                  onScheduleChange={(schedule) => setForm((current) => ({ ...current, schedule }))}
                  actionOptions={actionOptions}
                  userActionsHref={workspaceSettingsPath(workspaceId, "user-actions")}
                  showActionError={issues.includes("action_missing")}
                  showConditionErrors={issues.includes("condition_incomplete")}
                />
              )}
            </EditorPanelsProvider>
          </div>
        </div>

        <div className="hidden min-w-0 flex-1 bg-slate-100/70 lg:block">
          <CreativePreview
            view={toPreviewView(creative.id, form, style, {
              siteNotice: t("workspace.creatives.visitor_site_notice"),
              dismiss: t("workspace.creatives.visitor_dismiss"),
            })}
            siteName={siteName}
            device={device}
            onDeviceChange={setDevice}
            appearance={appearance}
            onAppearanceChange={setAppearance}
            actions={{
              onActivate: onPreviewActivate,
              onDismiss: () => toast(t("workspace.creatives.editor.preview_dismiss")),
              onLinkPress: (url) => toast(t("workspace.creatives.editor.preview_opens_link", { url })),
            }}
          />
        </div>
      </div>

      <LastOpenerConfirmationModal
        open={relinkWarningIntent !== null}
        onClose={() => setRelinkWarningIntent(null)}
        surveyName={getOpenedSurveyName(creative)}
        description={t("workspace.creatives.editor.relink_undo_note")}
        confirmText={t("workspace.creatives.editor.save_anyway")}
        isConfirming={isSaving}
        onConfirm={() => {
          if (relinkWarningIntent) void submit(relinkWarningIntent, { confirmed: true });
        }}
      />
    </div>
  );
};
