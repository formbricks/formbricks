"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useCustomCssValidation } from "@/modules/custom-css/components/hooks/use-custom-css-validation";
import { toCustomCssDraft } from "@/modules/custom-css/components/lib/draft";
import { workspaceSettingsPath } from "@/modules/settings/lib/routes";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useBeforeUnloadPrompt } from "@/modules/ui/hooks/use-before-unload-prompt";
import { useCreativeResource, useUpdateCreative } from "../../hooks/use-creative-editor";
import { useCreativeStatusChange } from "../../hooks/use-creative-status-change";
import type { TDestinationSurveyOption } from "../../lib/destination-options";
import {
  type TCreativeSaveIntent,
  buildCreativePatch,
  stopsOpeningSurvey,
  toCreativeEditorForm,
} from "../../lib/editor-form";
import {
  CUSTOM_STYLE_PANELS,
  PUBLISH_ISSUE_PANELS,
  type TEditorPanelId,
  getInitialOpenPanels,
  getInvalidParamPanel,
  withPanelsOpen,
} from "../../lib/editor-panels";
import { getOpenedSurveyName, surveyLeftUnopenedQuery } from "../../lib/last-opener-check";
import { getCreativesPath } from "../../lib/paths";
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
import { CREATIVE_CSS_SCOPE } from "../../lib/style";
import { type TCreativeDevice, withCustomStylesOn } from "../../lib/styling-form";
import { canChangeCreativeStatus } from "../../lib/summary";
import { CreativeTypeIcon } from "../creative-icons";
import { CreativeStatusPill } from "../creative-status-pill";
import { LastOpenerConfirmationModal } from "../last-opener-confirmation-modal";
import { PopupTakedownDialog } from "../popup-takedown-dialog";
import { CreativeStatusAction } from "../summary/creative-status-action";
import { ContentTab } from "./content-tab";
import {
  type TCreativeEditorProps,
  getEditorStyles,
  hasUnsavedChanges,
  useCreativeEditorToasts,
  usePickedSurvey,
  usePopupContentContext,
  usePopupPicks,
} from "./creative-editor-hooks";
import { CreativeEditorNotices } from "./creative-editor-notices";
import { CreativePreview } from "./creative-preview";
import { EditorPanelsProvider } from "./editor-primitives";
import { EditorTabs } from "./editor-tabs";
import { LanguageTab } from "./language-tab";
import { getPopupSettings } from "./popup/popup-settings";
import { PopupStylingTab } from "./popup/popup-styling-tab";
import { usePopupEditorLook } from "./popup/use-popup-editor-look";
import { SettingsTab } from "./settings-tab";
import { StylingTab } from "./styling-tab";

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
  isInAppBrandingEnabled,
  isStorageConfigured,
  isReadOnly,
}: Readonly<TCreativeEditorProps>) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const nameRef = useRef<HTMLInputElement>(null);
  const { data: creative } = useCreativeResource(initialCreative);
  const updateCreative = useUpdateCreative(initialCreative.id);
  const statusChange = useCreativeStatusChange({
    workspaceId,
    id: initialCreative.id,
    type: initialCreative.type,
  });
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
  // A Pop-up's look is its own (`usePopupEditorLook`), from its brand kit.
  const creativeStyling = form.styling.type === "popup" ? null : form.styling;
  const cssValidation = useCustomCssValidation({
    workspaceId,
    scope: CREATIVE_CSS_SCOPE,
    creativeType: form.styling.type,
    draft: toCustomCssDraft(form.styling.theme.customCss),
    enabled: form.styling.theme.customStyles,
  });
  const popupLook = usePopupEditorLook({
    workspaceId,
    creativeId: initialCreative.id,
    form,
    previewCss: cssValidation.previewCss,
    defaultKitStyling,
    isBrandingEnabled: isInAppBrandingEnabled,
  });
  const popupContext = usePopupContentContext({ workspaceId, form, creative, isStorageConfigured });
  const toasts = useCreativeEditorToasts({ onResume: () => statusChange.changeStatus("inProgress") });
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
  const popupPicks = usePopupPicks(creative);
  const { pickedSurvey, kitStyling } = usePickedSurvey({
    form,
    knownSurveys,
    linkedSurvey,
    linkedSurveyBrandKit,
    defaultKitStyling,
  });

  useBeforeUnloadPrompt(() => hasUnsavedChanges(form, creative), { enabled: canSave });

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
    toast.error(toasts.issueMessages[first]);
    return true;
  };

  const onSaveError = (error: Error) => {
    if (error instanceof V3ApiError && error.status === 409 && error.code === "conflict") {
      toasts.changedSinceOpened();
      return;
    }
    const refused = error instanceof V3ApiError ? error.invalid_params?.[0] : undefined;
    if (refused) {
      const tab = getInvalidParamTab(refused.name, form.languages.defaultLanguage);
      setServerIssueTab(tab);
      if (tab || refused.name === "name") goTo(tab);
      const panel = getInvalidParamPanel(refused.name);
      if (panel) setPanelsOpen([panel], true);
      // The server checks custom styles that are off too, and their cards are hidden: show the one to fix.
      if (panel && CUSTOM_STYLE_PANELS.includes(panel)) {
        setForm((current) => ({ ...current, styling: withCustomStylesOn(current.styling) }));
      }
    }
    toast.error(
      refused?.reason ?? getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))
    );
  };

  const submit = async (intent: TCreativeSaveIntent, { confirmed = false } = {}) => {
    if (flag(intent, getIssues(intent))) return;
    // The Pop-ups it opens are read now: one may have started or stopped since the editor read it.
    setPendingIntent(intent);
    // Without a fresh status the rule could take it live, so a failed read stops the save instead.
    let popups: Awaited<ReturnType<typeof popupPicks.readStates>>;
    try {
      popups = await popupPicks.readStates(queryClient, form.destination);
    } catch (error) {
      setPendingIntent(null);
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
      return;
    }
    // A Save never takes it live by itself (`save-status.ts`); Publish is the author going live.
    const { body, keptPaused } = keepSaveFromGoingLive(creative, buildCreativePatch(form, creative, intent), {
      surveys: toSurveyStates([...knownSurveys.values()]),
      popups,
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
    const submittedForm = form;
    // Refused (409) if the creative changed since this editor last read it, rather than overwriting that.
    updateCreative.mutate(
      { ...body, expectedUpdatedAt: creative.updatedAt },
      {
        onSuccess: (saved) => {
          // The form starts over from what was stored, so the server's normalising (and a Publish that
          // changed nothing else) doesn't leave "unsaved changes" behind. Edits made while it saved stay.
          setForm((current) => (current === submittedForm ? toCreativeEditorForm(saved) : current));
          toasts.saved(intent, saved, keptPaused);
        },
        onError: onSaveError,
        onSettled: () => setPendingIntent(null),
      }
    );
  };

  const { style, workspaceStyle } = getEditorStyles(creativeStyling, kitStyling, cssValidation.previewCss);

  const isSaving = updateCreative.isPending;
  // One write at a time: a save decides on the status the menu may be changing.
  const isBusy = isSaving || statusChange.isPending;
  // Like the summary: a published creative gets a status button; a Draft goes live with Activate.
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
          <EditorTabs activeTab={activeTab} onChange={setActiveTab} tabsWithIssues={tabsWithIssues} />
          {/*
            `relative`: the scroll box must be the containing block of absolutely positioned content
            (`sr-only` text, hidden form inputs). Otherwise that content is placed against the page
            instead, below the fold, and makes the document itself scroll: the editor then slid up
            out of view while the form was scrolled.
          */}
          <div className="relative min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50 p-5">
            <CreativeEditorNotices creative={creative} isReadOnly={isReadOnly} />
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
                  popup={{ ...popupContext, frameRadius: popupLook?.style.frame.borderRadius }}
                  popupPicker={popupPicks.picker}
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
              {activeTab === "styling" && form.styling.type === "popup" && popupLook && (
                <PopupStylingTab
                  styling={form.styling}
                  sections={form.content.type === "popup" ? form.content.sections : []}
                  onChange={(styling) => setForm((current) => ({ ...current, styling }))}
                  kits={popupLook.kits}
                  style={popupLook.style}
                  kitStyle={popupLook.kitStyle}
                  device={device}
                  onDeviceChange={setDevice}
                  appearance={appearance}
                  customCss={{ config: customCss, validation: cssValidation }}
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
                  popup={getPopupSettings(form.content, workspaceId, initialCreative.id)}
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
            popup={popupLook?.preview ?? null}
            siteName={siteName}
            device={device}
            onDeviceChange={setDevice}
            appearance={appearance}
            onAppearanceChange={setAppearance}
            actions={{
              onActivate: () =>
                toasts.previewActivated(
                  form.destination,
                  form.destination.type === "popup"
                    ? popupPicks.getName(form.destination.popupId)
                    : (pickedSurvey?.name ?? null)
                ),
              onDismiss: () => toast(t("workspace.creatives.editor.preview_dismiss")),
              onLinkPress: (url) => toast(t("workspace.creatives.editor.preview_opens_link", { url })),
              onClose: () => toast(t("workspace.creatives.popup.preview_close")),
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
      <PopupTakedownDialog {...statusChange.takedownDialog} />
    </div>
  );
};
