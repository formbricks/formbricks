"use client";

import { useRouter } from "next/navigation";
import {
  type Dispatch,
  type SetStateAction,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import { useTranslation } from "react-i18next";
import { ActionClass, Language, OrganizationRole } from "@formbricks/database/prisma-browser";
import { logger } from "@formbricks/logger";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { TSurveyQuota } from "@formbricks/types/quota";
import { TSegment } from "@formbricks/types/segment";
import type { TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import {
  TSurvey,
  TSurveyEditorTabs,
  TSurveyStatus,
  TSurveyStyling,
  TSurveyVisibility,
} from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { extractLanguageCodes, getEnabledLanguages } from "@/lib/i18n/utils";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import { type TStylingAppearance } from "@/lib/styling/dark-mode";
import type { TSurveyAccess } from "@/lib/survey/visibility/access";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useDocumentVisibility } from "@/lib/useDocumentVisibility";
import { loggableError } from "@/lib/utils/loggable-error";
import { isDeepEqual } from "@/lib/utils/object";
import {
  useBrandKitPreviewCss,
  useWorkspaceBrandKits,
} from "@/modules/brand-kits/hooks/use-workspace-brand-kits";
import { type TBrandKitOption } from "@/modules/brand-kits/lib/kit-look";
import {
  getPickedBrandKitPreviewCss,
  getPickerBrandKits,
  withBrandKitLook,
} from "@/modules/brand-kits/lib/picker";
import { useCustomCssValidation } from "@/modules/custom-css/components/hooks/use-custom-css-validation";
import { useLiveWorkspaceCustomCss } from "@/modules/custom-css/components/hooks/use-live-workspace-custom-css";
import { getCustomCssSource, toCustomCssDraft } from "@/modules/custom-css/components/lib/draft";
import { type TSurveyCustomCssEditorConfig } from "@/modules/custom-css/components/types";
import { useSurveyLinkedCreatives } from "@/modules/ee/creatives/hooks/use-survey-linked-creatives";
import type { TSurveyLinkedCreative } from "@/modules/ee/creatives/lib/survey-side";
import type { TSurveyDataRetentionContext } from "@/modules/ee/data-retention/types";
import { TTeamPermission } from "@/modules/ee/teams/workspace-teams/types/team";
import type { TRevealRequest } from "@/modules/survey/editor/components/block-card";
import { CollapsiblePreviewPanel } from "@/modules/survey/editor/components/collapsible-preview-panel";
import { EditorErrorBadge } from "@/modules/survey/editor/components/editor-error-badge";
import { EditorIssueBar } from "@/modules/survey/editor/components/editor-issue-bar";
import {
  EditorIssuesProvider,
  EditorValidationPassProvider,
} from "@/modules/survey/editor/components/editor-issues-context";
import { ElementsView } from "@/modules/survey/editor/components/elements-view";
import { EMBEDDED_DATA_CARD_ID } from "@/modules/survey/editor/components/embedded-data-card";
import { FlowView } from "@/modules/survey/editor/components/flow-view";
import { HistoryRevisionProvider } from "@/modules/survey/editor/components/history-revision-context";
import { LoadingSkeleton } from "@/modules/survey/editor/components/loading-skeleton";
import {
  OptionTextUnlocksProvider,
  useOptionTextUnlocksState,
} from "@/modules/survey/editor/components/option-text-unlocks-context";
import { SettingsView } from "@/modules/survey/editor/components/settings-view";
import { StylingView } from "@/modules/survey/editor/components/styling-view";
import { SurveyEditorTabs } from "@/modules/survey/editor/components/survey-editor-tabs";
import { SurveyMenuBar } from "@/modules/survey/editor/components/survey-menu-bar";
import { useSurveyEditorHistory } from "@/modules/survey/editor/hooks/use-survey-editor-history";
import { useTranslationStepToast } from "@/modules/survey/editor/hooks/use-translation-step-toast";
import { isCustomCssBlockingManualSave } from "@/modules/survey/editor/lib/custom-css-autosave";
import { describeRuleSummary } from "@/modules/survey/editor/lib/flow-outline-text";
import { hasSeenFlowTab, markFlowTabSeen } from "@/modules/survey/editor/lib/flow-tab-notice";
import {
  focusActiveTab,
  focusIssueTarget,
  focusSettingsField,
} from "@/modules/survey/editor/lib/focus-issue";
import {
  findIssueOwnerBlock,
  findRuleId,
  getElementToOpen,
  getIssueLocationDetail,
  getIssueSummaryLabel,
  mergeRepeatedIssues,
} from "@/modules/survey/editor/lib/issue-summary";
import { type TManualSave, getPersistedSurvey } from "@/modules/survey/editor/lib/persisted-survey";
import { scrollElementCardIntoView } from "@/modules/survey/editor/lib/utils";
import {
  type TEditorIssue,
  type TIssueTab,
  areIssueListsEqual,
  collectEditorIssues,
  getFlaggedPlaces,
  getIssueTargetIds,
  getPublishTargetStatus,
  reconcileIssues,
} from "@/modules/survey/editor/lib/validation-issues";
import { type TEditorWorkspace } from "@/modules/survey/editor/lib/workspace";
import { TFollowUpEmailToUser } from "@/modules/survey/editor/types/survey-follow-up";
import { FollowUpsView } from "@/modules/survey/follow-ups/components/follow-ups-view";
import { shouldShowFollowUpsTab } from "@/modules/survey/follow-ups/lib/deprecation";
import { isSurveyStylingApplied } from "@/modules/survey/lib/survey-look";
import { LanguageView } from "@/modules/survey/multi-language-surveys/components/language-view";
import { type TSurveySchedulingConfig } from "@/modules/survey/scheduling/lib/config";
import { RestrictedSurveyBanner } from "@/modules/survey/visibility/components/restricted-survey-banner";
import { showRestrictedBanner } from "@/modules/survey/visibility/lib/markers";
import {
  type TSurveyVisibilityUiGate,
  isOutboundBlocked,
  withoutVisibilityControls,
} from "@/modules/survey/visibility/lib/state";
import { type TErrorSummaryItem } from "@/modules/ui/components/error-summary/error-list";
import { PreviewSurvey } from "@/modules/ui/components/preview-survey";
import {
  FeatureUpsellProvider,
  type TFeatureUpsellContext,
} from "@/modules/upsell/components/feature-upsell-context";
import { getEditorWorkspace, getWorkspaceLanguages } from "../lib/api-client";
import type { TSharedSegmentEdit } from "../lib/shared-segment-edit";

// How long the preview trails the editor. Every preview render re-mounts the whole survey bundle, so
// following each keystroke made typing lag on large surveys (ENG-991).
const PREVIEW_DEBOUNCE_MS = 300;
// How long the issue list trails the editor after a failed save, so typing is not parsed on every keystroke.
const ISSUE_RECHECK_DEBOUNCE_MS = 300;
const NO_ISSUES: TEditorIssue[] = [];
// Memoized so the editor's per-keystroke re-renders skip the preview while its debounced inputs are
// unchanged; without it the preview would still re-render (and re-mount the survey) every time.
const MemoizedPreviewSurvey = memo(PreviewSurvey);
// The "Logic has moved" flag changes only through this editor, which tracks it in state as well.
const subscribeToNothing = () => () => {};

interface SurveyEditorProps {
  survey: TSurvey;
  workspace: TEditorWorkspace;
  actionClasses: ActionClass[];
  contactAttributeKeys: TContactAttributeKey[];
  segments: TSegment[];
  responseCount: number;
  finishedResponseCount: number;
  membershipRole?: OrganizationRole;
  colors: string[];
  isUserTargetingAllowed?: boolean;
  hasContactDirectory: boolean;
  /** The survey's segment when it is from another contact directory than the workspace's (decision 4). */
  otherDirectorySegmentId?: string | null;
  isSpamProtectionAllowed?: boolean;
  isFormbricksCloud: boolean;
  isUnsplashConfigured: boolean;
  isQuotasAllowed: boolean;
  isCxMode: boolean;
  surveySchedulingConfig: TSurveySchedulingConfig;
  locale: TUserLocale;
  workspacePermission: TTeamPermission | null;
  /** The viewer may manage the workspace, which is what lets a translations upload create a language. */
  canManageWorkspace: boolean;
  mailFrom: string;
  workspaceLanguages: Language[];
  isSurveyFollowUpsAllowed: boolean;
  isWorkflowsAllowed: boolean;
  userEmail: string;
  teamMemberDetails: TFollowUpEmailToUser[];
  isStorageConfigured: boolean;
  quotas: TSurveyQuota[];
  isExternalUrlsAllowed: boolean;
  publicDomain: string;
  /** The access map and viewer the settings' upsells read (On, Upsell or nothing for Hidden). */
  featureUpsell: TFeatureUpsellContext;
  surveyVisibilityGate: TSurveyVisibilityUiGate;
  /** The effective visibility (a change in flight counts as restricted), not the stored flag. */
  visibility: TSurveyVisibility;
  surveyAccess: TSurveyAccess | null;
  ownerName: string | null;
  customCssEditor: TSurveyCustomCssEditorConfig;
  /** Null when the organisation isn't entitled to data retention. */
  dataRetention: TSurveyDataRetentionContext;
  /** The creatives that open this survey, read on the server (a survey they open publishes without a trigger). */
  linkedCreatives: TSurveyLinkedCreative[];
  /** The brand kit the survey is saved with (ENG-7663), read on the server. */
  brandKit: TBrandKitOption;
  /** Whether the viewer may edit the organization's kits (owners and managers): the Styling tab links there. */
  canEditBrandKits: boolean;
}

export const SurveyEditor = ({
  survey,
  workspace,
  workspaceLanguages,
  actionClasses,
  contactAttributeKeys,
  segments,
  responseCount,
  finishedResponseCount,
  membershipRole,
  colors,
  isUserTargetingAllowed = false,
  hasContactDirectory,
  otherDirectorySegmentId = null,
  isSpamProtectionAllowed = false,
  isFormbricksCloud,
  isUnsplashConfigured,
  isQuotasAllowed,
  isCxMode,
  surveySchedulingConfig,
  locale,
  workspacePermission,
  canManageWorkspace,
  mailFrom,
  isSurveyFollowUpsAllowed,
  isWorkflowsAllowed,
  userEmail,
  teamMemberDetails,
  isStorageConfigured,
  quotas,
  isExternalUrlsAllowed,
  publicDomain,
  featureUpsell,
  surveyVisibilityGate,
  visibility,
  surveyAccess,
  ownerName,
  customCssEditor,
  dataRetention,
  linkedCreatives: initialLinkedCreatives,
  brandKit,
  canEditBrandKits,
}: Readonly<SurveyEditorProps>) => {
  const linkedCreatives = useSurveyLinkedCreatives({
    workspaceId: survey.workspaceId,
    surveyId: survey.id,
    initialData: initialLinkedCreatives,
  });
  const isFollowUpsTabVisible = shouldShowFollowUpsTab({
    followUpCount: survey.followUps.length,
    isSurveyFollowUpsAllowed,
    isWorkflowsAllowed,
    followUpsAccess: featureUpsell.featureAccess["follow-ups"],
  });

  const [activeView, setActiveView] = useState<TSurveyEditorTabs>("elements");
  const [activeElementId, setActiveElementId] = useState<string | null>(null);
  // ENG-6929: the one-time "Logic has moved" notice, shown until the Flow tab has been opened once in
  // this browser. Read from storage on the client only (the server snapshot says "seen", so the notice
  // never flashes in and out on hydration); opening the Flow tab hides it for this page view even
  // where storage is refused.
  const hasSeenFlowInBrowser = useSyncExternalStore(subscribeToNothing, hasSeenFlowTab, () => true);
  const [hasOpenedFlow, setHasOpenedFlow] = useState(false);
  if (activeView === "flow" && !hasOpenedFlow) setHasOpenedFlow(true);
  useEffect(() => {
    if (activeView === "flow") markFlowTabSeen();
  }, [activeView]);
  const showLogicMovedNotice = !hasSeenFlowInBrowser && !hasOpenedFlow;
  // Set value's field picker, when the survey has no Calculated field: the card where one is added.
  const openEmbeddedDataCard = useCallback(() => {
    setActiveView("elements");
    setActiveElementId(EMBEDDED_DATA_CARD_ID);
    scrollElementCardIntoView(EMBEDDED_DATA_CARD_ID);
  }, []);
  // `localSurvey` must stay a structural clone of `survey`: the menu bar compares the two with
  // `isDeepEqual` to gate the draft auto-save, the back-navigation dialog and the beforeunload
  // prompt, and that comparison short-circuits on differing key counts. The inlined
  // `embeddedFields` is the editor's Embedded Data state (ENG-2628) — the Variables and Hidden
  // Fields cards edit it and every editor surface reads it — so it must arrive here exactly as the
  // server sent it and be sent back the same way, which is also what keeps that comparison honest.
  const [localSurvey, setLocalSurvey] = useState<TSurvey | null>(() => structuredClone(survey));
  // ADR 0069: option texts unlocked on a published survey stay unlocked until the editor reloads.
  const optionTextUnlocks = useOptionTextUnlocksState();
  // Only the preview trails; the editor panes keep reading `localSurvey` so input stays immediate.
  const debouncedPreviewSurvey = useDebouncedValue(localSurvey, PREVIEW_DEBOUNCE_MS);
  const { t, i18n } = useTranslation();
  // What stopped the last save or publish, and the status it was heading for. Null until one has been
  // refused, so nothing is flagged before the author tries to publish.
  const [issueReport, setIssueReport] = useState<{
    issues: TEditorIssue[];
    // Every place the attempt flagged, kept after a place is fixed so breaking it again flags it again.
    flaggedPlaces: Set<string>;
    targetStatus: TSurveyStatus;
  } | null>(null);
  // A failed save or publish that is not about the survey's content: the server refused, or the network failed.
  const [systemError, setSystemError] = useState<{ message: string; isRefusal: boolean } | null>(null);
  // Bumped on every failed save or publish that is not about the content; the bar moves focus to its heading.
  const [summaryFocusRequest, setSummaryFocusRequest] = useState(0);
  // The failure whose bar already took focus: switching tabs must not take it again.
  const [focusedSummaryRequest, setFocusedSummaryRequest] = useState(0);
  // The list the menu bar's red badge opens.
  const [isErrorPanelOpen, setIsErrorPanelOpen] = useState(false);
  // Bumped when an issue's link is followed, so a question card the author folded opens again.
  const [revealRequest, setRevealRequest] = useState<TRevealRequest | null>(null);
  // The Flow tab's open blocks, kept here because the tab unmounts on every switch: coming back keeps
  // what was opened and closed. It opens with every block collapsed.
  // The rule an error in the list points at: the Flow tab opens it, so its fields exist when focus goes there.
  const [flowRuleToOpen, setFlowRuleToOpen] = useState<{ id: string; request: number } | null>(null);
  const [flowExpandedBlockIds, setFlowExpandedBlockIds] = useState<Set<string>>(() => new Set());
  // Bumped for every refused attempt (and every blocked-button click that lists errors): the Flow tab opens the
  // first flagged rule once per value, and the editor keeps the last one it handled across tab switches.
  const [validationPass, setValidationPass] = useState(0);
  const flowHandledPassRef = useRef(0);
  const [hasIncompleteTranslations, setHasIncompleteTranslations] = useState(false);
  // The language an error in the list is about: the Language tab opens its missing texts.
  const [translationsToFix, setTranslationsToFix] = useState<string | null>(null);
  // Held here rather than in the targeting card, which unmounts with the Settings tab (ENG-6957).
  const [sharedSegmentEdit, setSharedSegmentEdit] = useState<TSharedSegmentEdit | null>(null);

  const [selectedLanguageCode, setSelectedLanguageCode] = useState<string>("default");

  // ENG-3395. Visibility is changed through its own endpoint, never by a survey save, and the server
  // decides together what is now enforced and why this user can see the survey. So after a change the
  // route is refreshed and the banner, the Follow-ups tab and the menu bar all render from the one
  // server answer (effective visibility, pending value, access), instead of patching one of them
  // locally. The refresh leaves `localSurvey` alone, and the dirty check ignores the visibility
  // columns (`unsaved-changes.ts`), so it never makes the editor look dirty.
  const router = useRouter();
  const [isVisibilityTurnedOff, setIsVisibilityTurnedOff] = useState(false);
  // `visibility_not_enabled` takes the controls away at once; what is still enforced comes back from
  // the refresh, so the banner and the Follow-ups notice follow the server rather than this answer.
  const visibilityGate = isVisibilityTurnedOff
    ? withoutVisibilityControls(surveyVisibilityGate)
    : surveyVisibilityGate;
  // The menu bar decides from `visibility` whether Activate asks "Who can view this survey?", so it must
  // not act on the value from before a change: Activate is disabled until the refreshed route commits.
  const [isVisibilityRefreshing, startVisibilityRefresh] = useTransition();
  const handleVisibilityChanged = useCallback(() => startVisibilityRefresh(() => router.refresh()), [router]);
  // Stable: the Collaborate modal runs it from an effect.
  const handleVisibilityNotEnabled = useCallback(() => {
    setIsVisibilityTurnedOff(true);
    startVisibilityRefresh(() => router.refresh());
  }, [router]);

  // `isFollowUpsTabVisible` tracks the server `survey` prop, which a manual save refreshes (both the
  // save and the draft save call `router.refresh()`). Deleting the last follow-up therefore hides the
  // tab while `activeView` — client state — still points at it, leaving an empty main pane with no
  // tab selected. Fall back to the elements view so the deletion flow cannot dead-end.
  useEffect(() => {
    if (!isFollowUpsTabVisible && activeView === "followUps") {
      setActiveView("elements");
    }
  }, [isFollowUpsTabVisible, activeView]);
  const surveyEditorRef = useRef(null);
  const [localWorkspace, setLocalWorkspace] = useState<TEditorWorkspace>(workspace);
  const [localWorkspaceLanguages, setLocalWorkspaceLanguages] = useState<Language[]>(workspaceLanguages);
  /** A manual save or publish is in flight; its response replaces the editor's survey when it lands. */
  const [isSurveyWritePending, setIsSurveyWritePending] = useState(false);
  // ENG-7425. Undo and redo over `localSurvey`, off while a manual save or publish is in flight: its
  // answer replaces the working copy.
  const history = useSurveyEditorHistory({
    localSurvey,
    setLocalSurvey,
    canEdit: !isSurveyWritePending,
    onStepApplied: useTranslationStepToast(locale),
  });
  // ENG-7503. "Changes saved." shows when the save answers, but `survey` only follows once the refresh
  // that save starts has landed, so every reader of the stored survey takes the save's own answer until
  // then. The ref names the server survey when the answer lands, not when Save was clicked.
  const [lastManualSave, setLastManualSave] = useState<TManualSave | null>(null);
  const serverSurveyRef = useRef(survey);
  useEffect(() => {
    serverSurveyRef.current = survey;
  }, [survey]);
  const handleManualSave = useCallback(
    (savedSurvey: TSurvey) => setLastManualSave({ serverSurvey: serverSurveyRef.current, savedSurvey }),
    []
  );
  const persistedSurvey = getPersistedSurvey(survey, lastManualSave);

  /** A translations upload created a workspace language; put it in the picker without waiting for a tab switch. */
  const handleWorkspaceLanguageCreated = (language: Language) => {
    setLocalWorkspaceLanguages((current) =>
      current.some(({ id }) => id === language.id)
        ? current
        : [...current, language].sort((a, b) => a.code.localeCompare(b.code))
    );
  };

  // ENG-7663: the survey renders with its own brand kit (ADR-0067). The picker in the Styling tab moves the
  // draft to another kit; the save sends `brandKitId`, which the server checks. The editor, the Styling tab
  // and the preview read the picked kit's look through a workspace-shaped object.
  const brandKitsQuery = useWorkspaceBrandKits({ workspaceId: workspace.id });
  const { kits: pickerBrandKits, selected: savedBrandKit } = getPickerBrandKits({
    usable: brandKitsQuery.data,
    current: brandKit,
  });
  const selectedBrandKitId = localSurvey?.brandKitId ?? brandKit.id;
  const selectedBrandKit = pickerBrandKits.find((kit) => kit.id === selectedBrandKitId) ?? savedBrandKit;
  const editorWorkspace = useMemo(
    () => withBrandKitLook(localWorkspace, selectedBrandKit),
    [localWorkspace, selectedBrandKit]
  );
  const handleBrandKitChange = useCallback(
    (brandKitId: string) => setLocalSurvey((prev) => (prev ? { ...prev, brandKitId } : prev)),
    []
  );

  const [styling, setStyling] = useState<TSurveyStyling | null>(localSurvey?.styling ?? null);
  const [localStylingChanges, setLocalStylingChanges] = useState<TSurveyStyling | null>(null);
  // Light / Dark selector of the Styling tab (D14). The preview follows it while that tab is open.
  const [stylingAppearance, setStylingAppearance] = useState<TStylingAppearance>("light");

  // Survey Custom CSS is checked here rather than in the Styling tab because the preview needs its
  // output on every tab: the preview only ever renders CSS the server validated for the current draft
  // (ENG-3553). Workspace CSS always applies; the survey's own only while its style overrides do.
  const surveyCustomCssValidation = useCustomCssValidation({
    workspaceId: workspace.id,
    scope: "survey",
    surveyId: survey.id,
    draft: toCustomCssDraft(getCustomCssSource(localSurvey?.customCss)),
    enabled: true,
  });
  // The saved kit's CSS, read by the page. When that kit is the Workspace default kit, CSS saved in another
  // tab reaches the preview and the inherited panel without a reload (the live read is the default kit's).
  const liveWorkspaceCss = useLiveWorkspaceCustomCss({
    workspaceId: workspace.id,
    enabled: brandKit.isWorkspaceDefault,
    initial: { source: customCssEditor.workspace.source, compiled: customCssEditor.workspace.compiled },
  });
  // A kit picked but not saved yet: its CSS is not on the page, so the preview reads its compiled CSS
  // from the server (none while that is pending, never the previous kit's). Its source stays there.
  const isSavedBrandKitSelected = selectedBrandKit.id === brandKit.id;
  const pickedBrandKitCss = useBrandKitPreviewCss({
    workspaceId: workspace.id,
    brandKitId: selectedBrandKit.id,
    enabled: !isSavedBrandKitSelected,
  });
  const workspaceCompiledCss = getPickedBrandKitPreviewCss({
    isSavedKitPicked: isSavedBrandKitSelected,
    savedKitCss: liveWorkspaceCss.compiled,
    pickedKitCss: pickedBrandKitCss.data?.compiled,
  });
  const liveCustomCssEditor = useMemo(
    () => ({
      ...customCssEditor,
      workspace: {
        ...customCssEditor.workspace,
        source: isSavedBrandKitSelected ? liveWorkspaceCss.source : null,
        compiled: workspaceCompiledCss,
      },
    }),
    [customCssEditor, isSavedBrandKitSelected, liveWorkspaceCss.source, workspaceCompiledCss]
  );
  const isSurveyCssApplied = isSurveyStylingApplied(selectedBrandKit.styling, localSurvey?.styling);
  const surveyPreviewCss = isSurveyCssApplied ? surveyCustomCssValidation.previewCss : null;
  // Stable, so the memoized preview re-mounts the survey only when the validated CSS changes.
  const previewCustomCss = useMemo(
    () => ({ workspace: workspaceCompiledCss, survey: surveyPreviewCss }),
    [workspaceCompiledCss, surveyPreviewCss]
  );

  const fetchLatestWorkspaceData = useCallback(async () => {
    // Settled rather than all-or-nothing: a refresh that fails keeps what the editor has, each half on
    // its own, as it always did.
    const [workspaceResult, languagesResult] = await Promise.allSettled([
      getEditorWorkspace(localWorkspace.id),
      getWorkspaceLanguages(localWorkspace.id),
    ]);

    // Kept by identity when nothing changed: a new object re-renders every block card and the preview.
    if (workspaceResult.status === "fulfilled") {
      const workspaceData = workspaceResult.value;
      setLocalWorkspace((current) => (isDeepEqual(current, workspaceData) ? current : workspaceData));
    }

    if (languagesResult.status === "fulfilled") {
      const languagesData = languagesResult.value;
      setLocalWorkspaceLanguages((current) =>
        isDeepEqual(current, languagesData) ? current : languagesData
      );
    }
  }, [localWorkspace.id]);

  // Both reads are settled, so this rejects only on a bug in the state updates; log that one.
  const refreshOnVisible = useCallback(() => {
    fetchLatestWorkspaceData().catch((error: unknown) => {
      logger.error(loggableError(error), "Failed to refresh the editor's workspace data");
    });
  }, [fetchLatestWorkspaceData]);

  useDocumentVisibility(refreshOnVisible);

  // Recovery only: `localSurvey` is seeded from `survey` in its `useState` initializer, so this does
  // nothing unless something ever resets it to null (the `LoadingSkeleton` guard below is the state it
  // recovers from). It must not queue an update otherwise, not even one that returns `current`: queued
  // while the page hydrates, that update gets idle priority, and React runs every later `setLocalSurvey`
  // updater again on each render until it is done. Each run is a new survey for the undo history to
  // follow, so opening Settings at that moment crashed the editor (maximum update depth). The active
  // element is not set here: the `[localSurvey?.type]` effect below already picks the first element
  // whenever `localSurvey` appears.
  const isLocalSurveyMissing = localSurvey === null;
  useEffect(() => {
    if (!isLocalSurveyMissing) return;
    // Must stay identical to the `useState` initializer above: the working copy is compared
    // against `survey` key-for-key by the menu bar, so any reshaping has to apply to both or neither.
    setLocalSurvey(structuredClone(survey));
  }, [isLocalSurveyMissing, survey]);

  // when the survey type changes, we need to reset the active element id to the first element
  useEffect(() => {
    const firstBlock = localSurvey?.blocks[0];
    if (firstBlock) {
      setActiveElementId(firstBlock.elements[0]?.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally resets active element only when the survey type changes, not on every block edit
  }, [localSurvey?.type]);

  useEffect(() => {
    if (!localSurvey?.languages) return;
    const enabledLanguageCodes = extractLanguageCodes(getEnabledLanguages(localSurvey.languages ?? []));
    if (!enabledLanguageCodes.includes(selectedLanguageCode)) {
      setSelectedLanguageCode("default");
    }
  }, [localSurvey?.languages, selectedLanguageCode]);

  // How the preview's banner reads a rule before the first question that screened it out: as the
  // Flow tab writes it (ENG-6969 T13 ①).
  const textLocale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const describeStartRule = useCallback(
    (rule: TSurveyBlockLogic, previewed: TSurvey) =>
      describeRuleSummary(rule, previewed, t, { locale: textLocale }),
    [t, textLocale]
  );

  const issues = issueReport?.issues ?? NO_ISSUES;
  // Nothing left to list: the list closes, and opens closed the next time errors appear.
  if (issues.length === 0 && isErrorPanelOpen) setIsErrorPanelOpen(false);
  // What the cards' red bars and borders are drawn from. A fresh array for every refused attempt, so a card
  // switches back to its Questions tab again on a second try.
  const invalidElements = useMemo(
    () =>
      issueReport ? getIssueTargetIds(issueReport.issues.filter((issue) => issue.tab === "elements")) : null,
    [issueReport]
  );
  // The same for the Flow tab, where rules and show-ifs are written: its rows and the Questions tab's cards
  // each only carry the problems that are theirs to fix.
  const invalidFlowIds = useMemo(
    () =>
      issueReport ? getIssueTargetIds(issueReport.issues.filter((issue) => issue.tab === "flow")) : null,
    [issueReport]
  );
  // The Survey Trigger card says so while a save is refused for a missing trigger (ENG-2581).
  const hasTriggerError = issues.some((issue) => issue.field === "trigger");

  const issueReportRef = useRef(issueReport);
  useEffect(() => {
    issueReportRef.current = issueReport;
  }, [issueReport]);

  const reportIssues = useCallback((found: TEditorIssue[], targetStatus: TSurveyStatus) => {
    setSystemError(null);
    const current = issueReportRef.current;
    // A draft save is refused only for Custom CSS. When a publish was refused before, that error joins its list
    // instead of replacing it, so the other markers stay until they are fixed.
    if (targetStatus === "draft" && current && current.targetStatus !== "draft") {
      const known = new Set(current.issues.map((issue) => issue.key));
      const mergedIssues = [...current.issues, ...found.filter((issue) => !known.has(issue.key))];
      const flaggedPlaces = new Set([...current.flaggedPlaces, ...getFlaggedPlaces(found)]);
      setIssueReport({ ...current, issues: mergedIssues, flaggedPlaces });
    } else {
      setIssueReport({ issues: found, flaggedPlaces: getFlaggedPlaces(found), targetStatus });
    }
    // Every refusal is a new pass, merged or not, so a folded card or rule with a problem opens again.
    setValidationPass((count) => count + 1);
    setSummaryFocusRequest((count) => count + 1);
  }, []);
  const clearIssues = useCallback(() => {
    setIssueReport(null);
    setSystemError(null);
  }, []);
  const reportSystemError = useCallback((message: string | null, isRefusal = false) => {
    setSystemError(message ? { message, isRefusal } : null);
    if (message) setSummaryFocusRequest((count) => count + 1);
  }, []);

  const collectFor = (editedSurvey: TSurvey, targetStatus: TSurveyStatus) =>
    collectEditorIssues(
      {
        survey: editedSurvey,
        selectedLanguageCode,
        finishedResponseCount,
        targetStatus,
        isOpenedByCreative: linkedCreatives.length > 0,
        isCustomCssBlocking: isCustomCssBlockingManualSave(surveyCustomCssValidation.status),
        locale,
        publishedLock: { storedSurvey: survey, unlockedOptionTexts: optionTextUnlocks.unlockedOptionTexts },
        persistedSurvey,
      },
      t
    );

  // After a refused attempt the issues follow the survey as it is edited: fixed ones disappear, broken ones
  // come back. The report stays (empty) after the last fix, so the badge returns if something breaks again.
  // The check runs when the survey settles, not when the report changes, because a fresh report was built from
  // the current survey already.
  const debouncedSurveyForIssues = useDebouncedValue(localSurvey, ISSUE_RECHECK_DEBOUNCE_MS);
  useEffect(() => {
    const report = issueReportRef.current;
    if (!report || !debouncedSurveyForIssues) return;
    // The custom CSS check is still running: its problem stays until it answers, and this runs again then.
    if (surveyCustomCssValidation.status === "pending") return;

    const next = reconcileIssues(
      report.flaggedPlaces,
      collectFor(debouncedSurveyForIssues, report.targetStatus)
    );
    setIssueReport((current) => {
      if (!current) return current;
      return areIssueListsEqual(current.issues, next) ? current : { ...current, issues: next };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see the comment above
  }, [debouncedSurveyForIssues, surveyCustomCssValidation.status]);

  if (!localSurvey) {
    return <LoadingSkeleton />;
  }

  // Clicking a disabled Activate, Save or Save & Close is asking for the list: the check runs again against the survey as it is now,
  // so the list has everything in the way, and the cards carry the same errors when the author goes to fix them.
  const openErrorPanel = () => {
    // A draft-save report (CSS only) must not narrow the list to draft rules: Activate needs more.
    const reported = issueReport?.targetStatus;
    const targetStatus = reported && reported !== "draft" ? reported : getPublishTargetStatus(localSurvey);
    const found = collectFor(localSurvey, targetStatus);
    setIssueReport(
      found.length > 0 ? { issues: found, flaggedPlaces: getFlaggedPlaces(found), targetStatus } : null
    );
    setIsErrorPanelOpen(found.length > 0);
    if (found.length > 0) setValidationPass((count) => count + 1);
  };

  const goToIssue = (issue: TEditorIssue) => {
    setActiveView(issue.tab);

    // The list trails the survey a little: the language may be gone already.
    if (
      issue.tab === "language" &&
      localSurvey.languages.some(({ language }) => language.code === issue.languageCode)
    ) {
      setTranslationsToFix(issue.languageCode ?? null);
      return;
    }
    if (!issue.targetId) {
      // A Settings problem about one input (the response limit) lands on it.
      if (issue.tab === "settings" && focusSettingsField(issue.field)) return;
      // Nothing on the tab to land on (a Language or Settings entry): the tab itself, never the page body.
      focusActiveTab();
      return;
    }
    if (issue.tab === "elements") {
      setActiveElementId(getElementToOpen(localSurvey, issue.targetId));
      setRevealRequest((previous) => ({ request: (previous?.request ?? 0) + 1 }));
    }
    // The Flow tab opens the block that holds the rule, the show-if's question, or is the show-if's own block.
    const owner = issue.tab === "flow" ? findIssueOwnerBlock(localSurvey, issue.targetId) : undefined;
    if (owner) setFlowExpandedBlockIds((current) => new Set(current).add(owner.id));
    const ruleId = issue.tab === "flow" ? findRuleId(localSurvey, issue.targetId) : null;
    if (ruleId) setFlowRuleToOpen((previous) => ({ id: ruleId, request: (previous?.request ?? 0) + 1 }));
    focusIssueTarget(issue);
  };

  const tabLabels: Record<TIssueTab, string> = {
    elements: t("common.questions"),
    flow: t("workspace.surveys.edit.flow.tab"),
    styling: t("common.styling"),
    language: t("common.language"),
    settings: t("common.settings"),
    followUps: t("workspace.surveys.edit.follow_ups"),
  };
  const summaryEntries = mergeRepeatedIssues(issues).map(({ issue, count }) => ({
    tab: issue.tab,
    item: {
      key: issue.key,
      label: getIssueSummaryLabel(issue, count, t),
      group: tabLabels[issue.tab],
      location: issue.location,
      locationDetail: getIssueLocationDetail(localSurvey, issue),
      onSelect: () => goToIssue(issue),
    } satisfies TErrorSummaryItem,
  }));
  const summaryItems: TErrorSummaryItem[] = summaryEntries.map((entry) => entry.item);

  // After the null guard, we can safely narrow the setter type for child components
  const setLocalSurveyNonNull = setLocalSurvey as Dispatch<SetStateAction<TSurvey>>;
  const previewSurvey = debouncedPreviewSurvey ?? localSurvey;

  const editor = (
    <div className="flex h-full w-full flex-col">
      <SurveyMenuBar
        setLocalSurvey={setLocalSurveyNonNull}
        setLocalSurveyFromServer={history.setLocalSurveyFromServer}
        history={history}
        localSurvey={localSurvey}
        survey={survey}
        persistedSurvey={persistedSurvey}
        activeId={activeView}
        setActiveId={setActiveView}
        onIssuesFound={reportIssues}
        onIssuesCleared={clearIssues}
        onSystemError={reportSystemError}
        errorCount={issues.length}
        onBlockedClick={openErrorPanel}
        errorBadge={
          issues.length > 0 ? (
            <EditorErrorBadge
              items={summaryItems}
              errorCount={issues.length}
              open={isErrorPanelOpen}
              onOpenChange={setIsErrorPanelOpen}
            />
          ) : null
        }
        workspace={localWorkspace}
        responseCount={responseCount}
        finishedResponseCount={finishedResponseCount}
        selectedLanguageCode={selectedLanguageCode}
        isCxMode={isCxMode}
        locale={locale}
        isStorageConfigured={isStorageConfigured}
        visibilityGate={visibilityGate}
        effectiveVisibility={visibility}
        isVisibilityRefreshing={isVisibilityRefreshing}
        onVisibilityChanged={handleVisibilityChanged}
        onVisibilityNotEnabled={handleVisibilityNotEnabled}
        onWritePendingChange={setIsSurveyWritePending}
        onManualSave={handleManualSave}
        surveyAccess={surveyAccess}
        customCssValidationStatus={surveyCustomCssValidation.status}
        isOpenedByCreative={linkedCreatives.length > 0}
        sharedSegmentEdit={sharedSegmentEdit}
      />
      {showRestrictedBanner({
        enforced: visibilityGate.enforced,
        visibility,
        access: surveyAccess,
      }) && (
        // A full-width strip under the menu bar, like the bar itself.
        <RestrictedSurveyBanner ownerName={ownerName} className="rounded-none border-x-0 border-t-0 px-5" />
      )}
      <EditorIssueBar
        systemError={systemError}
        shouldFocus={summaryFocusRequest > focusedSummaryRequest}
        onFocused={() => setFocusedSummaryRequest(summaryFocusRequest)}
      />
      <div className="relative z-0 flex flex-1 overflow-hidden">
        <main
          className="relative z-0 w-full min-w-0 flex-1 overflow-y-auto bg-slate-50 focus:outline-hidden"
          ref={surveyEditorRef}>
          <SurveyEditorTabs
            activeId={activeView}
            setActiveId={setActiveView}
            isCxMode={isCxMode}
            isFollowUpsTabVisible={isFollowUpsTabVisible}
            hasLanguageErrors={hasIncompleteTranslations}
          />

          {activeView === "elements" && (
            <ElementsView
              localSurvey={localSurvey}
              setLocalSurvey={setLocalSurveyNonNull}
              persistedSurvey={persistedSurvey}
              activeElementId={activeElementId}
              setActiveElementId={setActiveElementId}
              workspace={localWorkspace}
              invalidElements={invalidElements}
              revealRequest={revealRequest}
              isFormbricksCloud={isFormbricksCloud}
              isCxMode={isCxMode}
              locale={locale}
              responseCount={responseCount}
              isStorageConfigured={isStorageConfigured}
              quotas={quotas}
              isExternalUrlsAllowed={isExternalUrlsAllowed}
              showLogicMovedNotice={showLogicMovedNotice}
              onOpenFlow={() => setActiveView("flow")}
            />
          )}

          {activeView === "flow" && (
            <FlowView
              localSurvey={localSurvey}
              setLocalSurvey={setLocalSurveyNonNull}
              invalidElements={invalidFlowIds}
              expandedBlockIds={flowExpandedBlockIds}
              ruleToOpen={flowRuleToOpen}
              validationPass={validationPass}
              handledPassRef={flowHandledPassRef}
              onAddCalculatedField={openEmbeddedDataCard}
              setExpandedBlockIds={setFlowExpandedBlockIds}
            />
          )}

          {activeView === "styling" && (
            <StylingView
              colors={colors}
              workspaceId={workspace.id}
              localSurvey={localSurvey}
              setLocalSurvey={setLocalSurveyNonNull}
              workspace={editorWorkspace}
              brandKits={pickerBrandKits}
              selectedBrandKit={selectedBrandKit}
              onBrandKitChange={handleBrandKitChange}
              isBrandKitListFailed={brandKitsQuery.isError}
              canEditBrandKits={canEditBrandKits}
              styling={styling ?? null}
              setStyling={setStyling}
              localStylingChanges={localStylingChanges}
              setLocalStylingChanges={setLocalStylingChanges}
              isUnsplashConfigured={isUnsplashConfigured}
              isCxMode={isCxMode}
              isStorageConfigured={isStorageConfigured}
              appearance={stylingAppearance}
              setAppearance={setStylingAppearance}
              customCssEditor={liveCustomCssEditor}
              customCssValidation={surveyCustomCssValidation}
              savedCustomCss={persistedSurvey.customCss ?? null}
            />
          )}

          {activeView === "language" && (
            <LanguageView
              localSurvey={localSurvey}
              persistedSurvey={persistedSurvey}
              responseCount={responseCount}
              setLocalSurvey={setLocalSurveyNonNull}
              history={history}
              workspaceLanguages={localWorkspaceLanguages}
              canManageWorkspace={canManageWorkspace}
              onWorkspaceLanguageCreated={handleWorkspaceLanguageCreated}
              isWritePending={isSurveyWritePending}
              locale={locale}
              setHasIncompleteTranslations={setHasIncompleteTranslations}
              blockingCodes={issues.flatMap(({ tab, languageCode }) =>
                tab === "language" && languageCode ? [languageCode] : []
              )}
              requestedCode={translationsToFix}
              onRequestClosed={() => setTranslationsToFix(null)}
            />
          )}

          {activeView === "settings" && (
            <SettingsView
              dataRetention={dataRetention}
              localSurvey={localSurvey}
              setLocalSurvey={setLocalSurveyNonNull}
              actionClasses={actionClasses}
              contactAttributeKeys={contactAttributeKeys}
              segments={segments}
              responseCount={responseCount}
              finishedResponseCount={finishedResponseCount}
              membershipRole={membershipRole}
              isUserTargetingAllowed={isUserTargetingAllowed}
              hasContactDirectory={hasContactDirectory}
              otherDirectorySegmentId={otherDirectorySegmentId}
              isSpamProtectionAllowed={isSpamProtectionAllowed}
              workspacePermission={workspacePermission}
              isQuotasAllowed={isQuotasAllowed}
              quotas={quotas}
              surveySchedulingConfig={surveySchedulingConfig}
              locale={locale}
              appSetupCompleted={localWorkspace.appSetupCompleted}
              hasTriggerError={hasTriggerError}
              linkedCreatives={linkedCreatives}
              sharedSegmentEdit={sharedSegmentEdit}
              setSharedSegmentEdit={setSharedSegmentEdit}
              isFormbricksCloud={isFormbricksCloud}
              workspaceHeadScripts={localWorkspace.customHeadScripts ?? null}
              canManageWorkspace={canManageWorkspace}
            />
          )}

          {activeView === "followUps" && isFollowUpsTabVisible && (
            <FollowUpsView
              localSurvey={localSurvey}
              setLocalSurvey={setLocalSurveyNonNull}
              selectedLanguageCode={selectedLanguageCode}
              mailFrom={mailFrom}
              isSurveyFollowUpsAllowed={isSurveyFollowUpsAllowed}
              isWorkflowsAllowed={isWorkflowsAllowed}
              workspaceId={workspace.id}
              userEmail={userEmail}
              teamMemberDetails={teamMemberDetails}
              locale={locale}
              isRestricted={isOutboundBlocked(visibilityGate.enforced, { visibility })}
              workspaceName={localWorkspace.name}
            />
          )}
        </main>

        <CollapsiblePreviewPanel>
          {(collapsePreview) => (
            <MemoizedPreviewSurvey
              survey={previewSurvey}
              // The Flow tab's preview is for trying the flow: editing a rule there must not pull it
              // back to the question last active on the Questions tab.
              elementId={activeView === "flow" ? null : activeElementId}
              workspace={editorWorkspace}
              previewType={previewSurvey.type === "app" ? "modal" : "fullwidth"}
              languageCode={selectedLanguageCode}
              setLanguageCode={setSelectedLanguageCode}
              locale={locale}
              isSpamProtectionAllowed={isSpamProtectionAllowed}
              publicDomain={publicDomain}
              appearance={activeView === "styling" ? stylingAppearance : "light"}
              onAppearanceChange={
                activeView === "styling" && previewSurvey.type === "app" ? setStylingAppearance : undefined
              }
              customCss={previewCustomCss}
              describeStartRule={describeStartRule}
              onCollapse={collapsePreview}
            />
          )}
        </CollapsiblePreviewPanel>
      </div>
    </div>
  );

  return (
    <FeatureUpsellProvider value={featureUpsell}>
      <EditorIssuesProvider value={issues}>
        <EditorValidationPassProvider value={validationPass}>
          <OptionTextUnlocksProvider value={optionTextUnlocks}>
            <HistoryRevisionProvider value={history.revision}>{editor}</HistoryRevisionProvider>
          </OptionTextUnlocksProvider>
        </EditorValidationPassProvider>
      </EditorIssuesProvider>
    </FeatureUpsellProvider>
  );
};
