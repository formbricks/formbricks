"use client";

import { Redo2Icon, SettingsIcon, Undo2Icon, UsersIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import formbricks from "@formbricks/js";
import { TSegment } from "@formbricks/types/segment";
import {
  getDateFormatLockViolations,
  getPublishedLockViolations,
  parsePublishedLockErrorMessage,
} from "@formbricks/types/surveys/published-lock";
import {
  TSurvey,
  TSurveyEditorTabs,
  TSurveyStatus,
  TSurveyVisibility,
} from "@formbricks/types/surveys/types";
import { cn } from "@/lib/cn";
import { removeLocalStorage } from "@/lib/localStorage";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import type { TSurveyAccess } from "@/lib/survey/visibility/access";
import { isDeepEqual } from "@/lib/utils/object";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import type { TCustomCssValidationStatus } from "@/modules/custom-css/components/lib/validation";
import { type TWorkspaceWithoutCustomCss } from "@/modules/custom-css/lib/types";
import { createSegment } from "@/modules/ee/contacts/segments/lib/api-client";
import { useOptionTextUnlocks } from "@/modules/survey/editor/components/option-text-unlocks-context";
import { describeLockRefusal } from "@/modules/survey/editor/lib/code-messages";
import {
  getSurveyToAutosave,
  isCustomCssBlockingManualSave,
} from "@/modules/survey/editor/lib/custom-css-autosave";
import { adoptSegment } from "@/modules/survey/editor/lib/history-segment";
import { withPageDates } from "@/modules/survey/editor/lib/survey-dates";
import {
  buildDraftSurveyToPersist,
  buildSurveySavePayload,
} from "@/modules/survey/editor/lib/survey-save-payload";
import { resolveSegmentToSave } from "@/modules/survey/editor/lib/temporary-segment";
import { hasUnsavedSurveyChanges, isJustSavedBypassValid } from "@/modules/survey/editor/lib/unsaved-changes";
import { TSurveyDraft } from "@/modules/survey/editor/types/survey";
import { ActivateDialog } from "@/modules/survey/visibility/components/activate-dialog";
import { CollaborateModal } from "@/modules/survey/visibility/components/collaborate-modal";
import { useUpdateSurveyVisibility } from "@/modules/survey/visibility/hooks/use-update-survey-visibility";
import {
  type TActivationStep,
  planActivation,
  shouldAskWhoCanView,
} from "@/modules/survey/visibility/lib/activate-flow";
import { getRestrictedAuthor } from "@/modules/survey/visibility/lib/collaborate";
import { type TSurveyVisibilityUiGate, showVisibilityControls } from "@/modules/survey/visibility/lib/state";
import { Alert, AlertButton, AlertTitle } from "@/modules/ui/components/alert";
import { AlertDialog } from "@/modules/ui/components/alert-dialog";
import { Button } from "@/modules/ui/components/button";
import { EditorMenuBar } from "@/modules/ui/components/editor-menu-bar";
import { InfoTooltipContent } from "@/modules/ui/components/info-tooltip";
import { Tooltip, TooltipProvider, TooltipRenderer, TooltipTrigger } from "@/modules/ui/components/tooltip";
import { saveSurvey, saveSurveyDraft } from "../lib/api-client";
import { type TAutoSaveFailure } from "../lib/auto-save-badge";
import { createAutoSaveInFlight } from "../lib/auto-save-in-flight";
import { getPublishedSurveyPath } from "../lib/publish-path";
import { createSaveAttemptOrder } from "../lib/save-attempt-order";
import {
  type TSharedSegmentEdit,
  isSaveBlockedBySharedSegmentEdit,
  withSavedSharedSegment,
} from "../lib/shared-segment-edit";
import { type TEditorIssue, collectEditorIssues, getCustomCssIssue } from "../lib/validation-issues";
import { AutoSaveIndicator } from "./auto-save-indicator";

interface SurveyMenuBarProps {
  localSurvey: TSurvey;
  survey: TSurvey;
  /** React's own setter, for the author's edits made here (the name). */
  setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  /**
   * Writes what the server answered (a save's stored survey, a segment the auto-save adopts) without
   * an undo step. Takes the updater form: the auto-save adopts through it, so a value alone is not enough.
   */
  setLocalSurveyFromServer: Dispatch<SetStateAction<TSurvey>>;
  /** Undo and Redo for the survey; both are disabled while there is nothing to undo or redo. */
  history: { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean };
  activeId: TSurveyEditorTabs;
  setActiveId: React.Dispatch<React.SetStateAction<TSurveyEditorTabs>>;
  /** What stopped a save or publish: the editor lists it and marks the cards that carry it. */
  onIssuesFound: (issues: TEditorIssue[], targetStatus: TSurveyStatus) => void;
  /** A save or publish went ahead, so nothing is in the way any more. */
  onIssuesCleared: () => void;
  /** A save or publish that failed for a reason outside the survey's content; `null` clears it. */
  /** `isRefusal`: the server answered with its own reason, which then reads as the whole message. */
  onSystemError: (message: string | null, isRefusal?: boolean) => void;
  /** How many errors the survey has after a refused save or publish; Activate is disabled while there are any. */
  errorCount: number;
  /** The red badge listing them, shown between the auto-save badge and the Save button. */
  errorBadge: ReactNode;
  /** Activate, Save or Save & Close was clicked while disabled by errors: the editor opens the list. */
  onBlockedClick: () => void;
  workspace: TWorkspaceWithoutCustomCss;
  responseCount: number;
  finishedResponseCount: number;
  selectedLanguageCode: string;
  isCxMode: boolean;
  locale: string;
  isStorageConfigured: boolean;
  /**
   * ENG-3395: the restricted-surveys gate — the server-side flags, with the controls turned off for
   * the rest of the session when the server reports visibility as not enabled. Owned by the editor,
   * which the Follow-ups tab reads as well.
   */
  visibilityGate: TSurveyVisibilityUiGate;
  /** The effective visibility, from the server; pending counts as restricted. */
  effectiveVisibility: TSurveyVisibility;
  /**
   * The refresh after a visibility change has not landed yet, so `effectiveVisibility` may still be the
   * old value. Activate waits for it: acting on the old value skips the "Who can view this survey?"
   * question for a survey just restricted, or asks it for one just made visible.
   */
  isVisibilityRefreshing: boolean;
  /** A change was stored (in effect or pending): the editor refreshes what it shows from the server. */
  onVisibilityChanged: () => void;
  onVisibilityNotEnabled: () => void;
  /**
   * A manual save or a publish is in flight. Its response replaces the editor's survey with the copy the
   * request carried, so an editor surface that writes a whole survey (the translations upload) must wait
   * for it; `true` until the response has landed.
   */
  onWritePendingChange?: (pending: boolean) => void;
  /**
   * A manual save stored the survey it returns. The editor's `survey` prop only follows once the
   * refresh the save starts has landed, so a check that needs the stored survey reads this first.
   */
  onManualSave: (savedSurvey: TSurvey) => void;
  /** The stored survey as of the latest successful save (`getPersistedSurvey`): the CTA URLs it holds may stay. */
  persistedSurvey: TSurvey;
  /** Why this user can see the survey; `null` while the gate is off. */
  surveyAccess: TSurveyAccess | null;
  /** The author's display name; `null` when the survey has no owner or the gate is off. */
  ownerName: string | null;
  /**
   * Where the check of the survey's Custom CSS draft stands (ENG-3553). Saving and publishing are
   * blocked while it is `invalid`; the autosave sends the draft only once it is `valid` (or there is
   * no CSS) and keeps the last saved CSS otherwise, so other edits still save.
   */
  customCssValidationStatus?: TCustomCssValidationStatus;
  /** A non-archived creative opens this survey, so it publishes without a trigger of its own. */
  isOpenedByCreative: boolean;
  /**
   * The shared-segment edit open in the targeting card (ENG-6957). A survey save does not write a shared
   * segment, so Save and Publish stop while it holds unsaved filters, and the autosave sends its stored
   * filters, so other edits still save.
   */
  sharedSegmentEdit?: TSharedSegmentEdit | null;
}

/**
 * A save the server answered with a refusal, which carries the reason the toast shows. Anything else (the
 * network, the timeout, a proxy's error page) never reached a reason and is logged.
 */
const isAnsweredRefusal = (error: unknown): error is V3ApiError =>
  error instanceof V3ApiError && error.status !== 0;

/**
 * Wraps a button that errors have switched off: the tooltip says why, and only shows while blocked. The button
 * itself uses aria-disabled, not disabled, because a disabled button takes no hover or click, and both are needed.
 */
const ErrorBlockedTooltip = ({
  blocked,
  message,
  children,
}: {
  readonly blocked: boolean;
  readonly message: string;
  readonly children: ReactNode;
}) => (
  <TooltipProvider>
    <Tooltip open={blocked ? undefined : false}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <InfoTooltipContent side="bottom" align="end">
        {message}
      </InfoTooltipContent>
    </Tooltip>
  </TooltipProvider>
);

export const SurveyMenuBar = ({
  localSurvey,
  survey,
  setLocalSurvey,
  setLocalSurveyFromServer,
  history,
  activeId,
  setActiveId,
  onIssuesFound,
  onIssuesCleared,
  onSystemError,
  errorCount,
  errorBadge,
  onBlockedClick,
  workspace,
  responseCount,
  finishedResponseCount,
  selectedLanguageCode,
  isCxMode,
  locale,
  isStorageConfigured,
  visibilityGate,
  effectiveVisibility,
  isVisibilityRefreshing,
  onVisibilityChanged,
  onVisibilityNotEnabled,
  onWritePendingChange,
  onManualSave,
  persistedSurvey,
  surveyAccess,
  ownerName,
  customCssValidationStatus = "empty",
  isOpenedByCreative,
  sharedSegmentEdit = null,
}: Readonly<SurveyMenuBarProps>) => {
  const workspaceBasePath = `/workspaces/${workspace.id}`;
  const { t } = useTranslation();
  // ADR 0069: a save of a published survey carries the option texts the editor unlocked.
  const { unlockedOptionTexts } = useOptionTextUnlocks();
  const router = useRouter();
  const [audiencePrompt, setAudiencePrompt] = useState(true);
  const [isConfirmDialogOpen, setConfirmDialogOpen] = useState(false);
  const [isSurveyPublishing, setIsSurveyPublishing] = useState(false);
  const [isSurveySaving, setIsSurveySaving] = useState(false);
  const [lastAutoSaved, setLastAutoSaved] = useState<Date | null>(null);
  // Set when an auto-save tick does not land -- the request failed, or the server refused it -- and
  // cleared by the next save that does. `retrying` while the tick keeps going (it re-sends the whole
  // draft, so a retry cannot apply anything twice). This only makes sure the indicator stops claiming
  // the work is safe while it is not (ENG-2899).
  const [autoSaveFailure, setAutoSaveFailure] = useState<TAutoSaveFailure | null>(null);
  // The indicator follows the newest save attempt to settle, by start order, not whichever response
  // arrives last. Saves are plain requests, so they can overlap and settle in any order; see
  // save-attempt-order.ts. One ordering per editor.
  const [saveAttemptOrder] = useState(createSaveAttemptOrder);
  // The tick in flight, which a manual save, publish or schedule waits out before it sends.
  const [autoSaveInFlight] = useState(createAutoSaveInFlight);
  const isSuccessfullySavedRef = useRef(false);
  const isAutoSavingRef = useRef(false);
  const isSurveyPublishingRef = useRef(false);

  // Refs for interval-based auto-save (to access current values without re-creating interval)
  const localSurveyRef = useRef(localSurvey);
  const surveyRef = useRef(survey);
  const isSurveySavingRef = useRef(isSurveySaving);
  // A snapshot of what the last successful save returned. The `survey` prop is the other persisted
  // state; the two are not interchangeable, so the dirty checks below compare against both. Cloned
  // rather than aliased, so a later in-place edit of the editor's own survey cannot drag the
  // snapshot along with it and hide the change.
  const lastSavedSurveyRef = useRef<TSurvey | null>(null);

  const [isActivateDialogOpen, setIsActivateDialogOpen] = useState(false);
  const [isCollaborateModalOpen, setIsCollaborateModalOpen] = useState(false);
  const [isChangingVisibility, setIsChangingVisibility] = useState(false);
  const updateSurveyVisibility = useUpdateSurveyVisibility();
  const canManageVisibility = showVisibilityControls(visibilityGate, surveyAccess);
  const restrictedAuthor = getRestrictedAuthor(surveyAccess, ownerName);

  // Stable: the Collaborate modal runs it from an effect.
  const handleVisibilityNotEnabled = useCallback(() => {
    onVisibilityNotEnabled();
    setIsActivateDialogOpen(false);
  }, [onVisibilityNotEnabled]);

  // Opening the settings tab answers the audience prompt. Adjusted during render.
  if (audiencePrompt && activeId === "settings") {
    setAudiencePrompt(false);
  }

  const isLinkSurvey = localSurvey.type === "link";

  // Keep refs updated for interval-based auto-save
  useEffect(() => {
    localSurveyRef.current = localSurvey;
  }, [localSurvey]);

  useEffect(() => {
    surveyRef.current = survey;
  }, [survey]);

  const customCssValidationStatusRef = useRef(customCssValidationStatus);
  useEffect(() => {
    customCssValidationStatusRef.current = customCssValidationStatus;
  }, [customCssValidationStatus]);

  const sharedSegmentEditRef = useRef(sharedSegmentEdit);
  useEffect(() => {
    sharedSegmentEditRef.current = sharedSegmentEdit;
  }, [sharedSegmentEdit]);

  useEffect(() => {
    isSurveySavingRef.current = isSurveySaving;
  }, [isSurveySaving]);

  // A translations upload writes a whole survey on Apply; a save already in flight would replace that
  // survey with the copy its request carried. Publish/schedule overwrite the editor the same way, so the
  // gate holds for every write the bar starts.
  useEffect(() => {
    onWritePendingChange?.(isSurveySaving || isSurveyPublishing);
  }, [isSurveySaving, isSurveyPublishing, onWritePendingChange]);

  // Reset the successfully saved flag when survey prop updates (page refresh complete)
  useEffect(() => {
    if (isSuccessfullySavedRef.current) {
      isSuccessfullySavedRef.current = false;
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new survey prop is the trigger that clears the flag
  }, [survey]);

  // An autosave sets the flag above without producing the `survey` prop that clears it, so a later
  // edit would keep the unload warning suppressed and let a reload discard it (ENG-2330).
  useEffect(() => {
    // Guarded rather than folded into the condition: this runs on every keystroke, and there is
    // nothing to retire while the bypass is not set.
    if (!isSuccessfullySavedRef.current) {
      return;
    }

    const isBypassValid = isJustSavedBypassValid(
      isSuccessfullySavedRef.current,
      hasUnsavedSurveyChanges(localSurvey, [survey, lastSavedSurveyRef.current])
    );

    if (!isBypassValid) {
      isSuccessfullySavedRef.current = false;
    }
  }, [localSurvey, survey]);

  useEffect(() => {
    const warningText = t("workspace.surveys.edit.unsaved_changes_warning");
    const handleWindowClose = (e: BeforeUnloadEvent) => {
      // Skip warning if we just successfully saved
      if (isSuccessfullySavedRef.current) {
        return;
      }

      if (hasUnsavedSurveyChanges(localSurvey, [survey, lastSavedSurveyRef.current])) {
        e.preventDefault();
        // oxlint-disable-next-line typescript/no-deprecated -- legacy Chromium shows no unload dialog without returnValue
        e.returnValue = warningText;
      }
    };

    window.addEventListener("beforeunload", handleWindowClose);
    return () => {
      window.removeEventListener("beforeunload", handleWindowClose);
    };
  }, [localSurvey, survey, t]);

  const clearSurveyLocalStorage = () => {
    removeLocalStorage(`${localSurvey.id}-columnOrder`);
    removeLocalStorage(`${localSurvey.id}-columnVisibility`);
  };

  /**
   * Whether the survey can be saved at `targetStatus`. When it cannot, the editor lists everything in the
   * way, not just the first problem: a missing trigger (ENG-2581), Custom CSS errors, the schema's
   * objections, and the survey-level rules. The server still enforces all of it.
   */
  const checkSurvey = (targetStatus: TSurveyStatus): boolean => {
    const found = collectEditorIssues(
      {
        survey: localSurvey,
        selectedLanguageCode,
        finishedResponseCount,
        targetStatus,
        isOpenedByCreative,
        isCustomCssBlocking: isCustomCssBlockingManualSave(customCssValidationStatus),
        locale,
        // ADR 0069: an unlocked option text the server would refuse is marked on its input before the save.
        publishedLock: { storedSurvey: survey, unlockedOptionTexts },
        persistedSurvey,
      },
      t
    );

    if (found.length > 0) {
      onIssuesFound(found, targetStatus);
      return false;
    }

    onIssuesCleared();
    return true;
  };

  // The wording for a failure that is not about the survey's content, picked by whether the browser says
  // it is online.
  const getSystemErrorMessage = (): string =>
    typeof navigator !== "undefined" && !navigator.onLine
      ? t("workspace.surveys.edit.issue_offline")
      : t("workspace.surveys.edit.issue_try_again");

  // ENG-6957: the survey save leaves a shared segment as stored, so a save now would drop the targeting
  // card's unsaved filters while reporting success. They are saved with the card's "Save".
  const blockOnUnsavedSharedSegmentEdit = (): boolean => {
    if (!isSaveBlockedBySharedSegmentEdit(localSurvey, sharedSegmentEdit)) return false;

    toast.error(t("workspace.segments.save_segment_changes_before_saving"));
    setActiveId("settings");
    return true;
  };

  const isPublishScheduled = localSurvey.status === "draft" && localSurvey.publishOn !== null;
  const draftSaveLabel = isPublishScheduled ? t("common.save_without_scheduling") : t("common.save_as_draft");
  let draftPrimaryLabel = t("workspace.surveys.edit.publish");
  if (isPublishScheduled) {
    draftPrimaryLabel = t("workspace.surveys.edit.schedule_survey");
  } else if (isCxMode) {
    draftPrimaryLabel = t("workspace.surveys.edit.save_and_close");
  }

  /*
   * **What every payload below sends for Embedded Data (ENG-2628).**
   *
   * `localSurvey.embeddedFields` is the editor's Embedded Data state — the Variables and Hidden
   * Fields cards write it — and on the wire it is the COMPLETE desired set for both sources. The
   * server writes the rows from it and derives `variables` / `hiddenFields` back off those rows on
   * every read (`toLegacyEmbeddedFields`), so the two legacy keys travelling in the same payload are
   * ignored: they are forwarded exactly as they arrived at mount, and nothing here recomputes them.
   * Deriving them client-side too would give one survey two descriptions that can disagree, which is
   * the failure this ticket removed.
   *
   * There is nothing to spell out at each call site: spreading `localSurvey` carries all three keys.
   *
   * The save return does not always replace the working copy, and the dirty check is what closes
   * that gap. `handleSurveySave` / `handleSurveySaveDraft` both `setLocalSurveyFromServer(response)`, so there
   * the freshly written rows — with their `id`, `key`, `locked` and minted storage keys — land back
   * in state. The interval auto-save below deliberately does **not**: it updates its refs only, to
   * avoid re-rendering the editor while the author is typing. So the working copy legitimately keeps
   * a card-built row with no `id` and the mount-time legacy keys, and `hasUnsavedSurveyChanges`
   * normalizes all three away before comparing (`editor/lib/unsaved-changes.ts`). Without that
   * normalization a `isDeepEqual` fails on the key count alone and the auto-save never stops.
   */

  const handleBack = () => {
    if (hasUnsavedSurveyChanges(localSurvey, [survey, lastSavedSurveyRef.current])) {
      setConfirmDialogOpen(true);
    } else {
      router.back();
    }
  };

  // A save creates a `temp` segment first, so its filters are stored with it.
  const handleSegmentUpdate = (): Promise<TSegment | null> =>
    resolveSegmentToSave(localSurvey, createSegment);

  // Interval-based auto-save for draft surveys (every 10 seconds)
  useEffect(() => {
    // Only set up interval for draft surveys
    if (localSurvey.status !== "draft" || localSurvey.publishOn !== null) return undefined;

    const runTick = async () => {
      // Skip if tab is not visible (no computation, no API calls for background tabs)
      if (document.hidden) return;

      // Skip if already saving, publishing, or auto-saving
      if (isAutoSavingRef.current || isSurveySavingRef.current || isSurveyPublishingRef.current) return;

      // A Custom CSS draft goes out only once its check has passed; until then the saved CSS stands in
      // for it, so an unchecked or invalid draft cannot fail the survey's other edits.
      // An open shared-segment edit goes out as the segment is stored (ENG-6957), so the autosave neither
      // claims it nor hands the stored filters back over it.
      const lastSaved = lastSavedSurveyRef.current ?? surveyRef.current;
      const currentSurvey = withSavedSharedSegment(
        getSurveyToAutosave(localSurveyRef.current, lastSaved, customCssValidationStatusRef.current),
        sharedSegmentEditRef.current,
        lastSaved.segment
      );

      // Check for changes using refs (avoids re-creating interval on every change), and skip if
      // there are none
      if (!hasUnsavedSurveyChanges(currentSurvey, [surveyRef.current, lastSavedSurveyRef.current])) {
        // Nothing is waiting to be saved, so nothing is lost either -- e.g. the author reverted the
        // edit a failed tick was carrying. (A no-op when the flag is already clear.)
        setAutoSaveFailure(null);
        return;
      }

      isAutoSavingRef.current = true;
      const attempt = saveAttemptOrder.begin();

      try {
        // A `temp` segment is created with its filters first, as a manual save does: sending `null` would
        // have the server create an empty one, and the adoption below would drop the filters an undo restored.
        const savedData = await saveSurveyDraft({
          ...currentSurvey,
          segment: await resolveSegmentToSave(currentSurvey, createSegment),
        } as unknown as TSurveyDraft);

        // The server deletes a private segment when a survey switches from app to link, so the
        // working copy has to take that back. Skipping it is not a cosmetic loss: the stale id
        // goes back out on the next save, `checkAppSurveySegment` throws
        // `ResourceNotFoundError`, and the catch below swallows it — so this block never runs
        // again and the editor cannot be saved or published until the page is reloaded.
        //
        // Through the updater rather than against `localSurveyRef` (ENG-3266), which is written in
        // a passive effect and so still names the sent object for as long as it takes React to
        // flush one — a window the response can land in, where the ref would overwrite whatever
        // the author changed mid-flight. `current` is the state itself, so the spread carries
        // those edits and replaces only the key the server owns.
        //
        // The one edit the spread could still lose is an edit to `segment` itself: `TargetingCard`
        // writes it on every change and is mounted for app surveys, so an author refining their
        // targeting while a tick is in flight would get `savedData.segment` — the segment as it
        // was when the request went out — written back over the newer one. So the guard is on
        // `segment` alone, against the value the working copy held when it was sent. Guarding on
        // the survey's object identity instead settles the same race by abandoning the adoption
        // after any unrelated keystroke, which is what left the editor unsaveable.
        //
        // `currentSurvey.segment` rather than what was serialized: a `temp` segment goes out as the
        // segment it was created as (or `null`), and comparing against the wire value would read that
        // rewrite as an author edit and never adopt the real segment the server answers with.
        //
        // The Embedded Data keys need no such adoption: `hasUnsavedSurveyChanges` normalizes them
        // on both sides, which settles the dirty check without re-rendering the editor at all.
        setLocalSurveyFromServer((current) => {
          if (!isDeepEqual(current.segment, currentSurvey.segment)) return current;
          if (isDeepEqual(current.segment, savedData.segment)) return current;
          // An undo while the tick was in flight can bring back an app survey on the segment this save
          // deleted. It takes a temporary segment with its filters (the next save creates it again):
          // `null` would leave the targeting card without a segment, and the deleted id would fail the save.
          return { ...current, segment: savedData.segment ?? adoptSegment(current, null) };
        });

        // Update surveyRef (not localSurvey state) to prevent re-renders during auto-save.
        // This keeps the UI stable while still tracking that changes have been saved.
        // The comparison uses refs, so this prevents unnecessary re-saves.
        surveyRef.current = { ...savedData };
        lastSavedSurveyRef.current = structuredClone(savedData);
        // Not while a shared-segment edit is unsaved (ENG-6957): the autosave holds it back and leaves
        // `localSurvey` as it is, so the effect that retires this flag would not run, and a reload would
        // discard the edit without the unload warning.
        isSuccessfullySavedRef.current = !isSaveBlockedBySharedSegmentEdit(
          localSurveyRef.current,
          sharedSegmentEditRef.current
        );
        // The refs above follow what the server stored either way; the indicator only follows the
        // newest attempt, so a tick that lands after a newer save failed does not say "saved".
        if (saveAttemptOrder.settle(attempt)) {
          setAutoSaveFailure(null);
          setLastAutoSaved(new Date());
        }
      } catch (e) {
        // This tick's save did not land: the server refused it (validation, a missing segment) or no
        // answer came back (a load balancer error page, a dropped connection, the timeout). Either is
        // just as unsaved, and nothing reaches `unhandledrejection` from here, so the indicator is the
        // only place the author can learn about it. The next tick sends the whole draft again.
        if (!isAnsweredRefusal(e)) console.error(e);
        if (saveAttemptOrder.settle(attempt)) setAutoSaveFailure("retrying");
      } finally {
        isAutoSavingRef.current = false;
      }
    };

    const intervalId = setInterval(() => autoSaveInFlight.track(runTick()), 10000);

    return () => clearInterval(intervalId);
  }, [
    autoSaveInFlight,
    localSurvey.publishOn,
    localSurvey.status,
    saveAttemptOrder,
    setLocalSurveyFromServer,
  ]);

  /**
   * Hold new ticks off and wait out the one in flight, so the save that follows is the last write the
   * server sees. Server actions went one at a time; these requests overlap. The ref is set here rather than
   * left to the effect that mirrors `isSurveySaving`, so a tick cannot start before that effect runs; the
   * caller clears it when it is done.
   */
  const waitOutAutoSave = async () => {
    isSurveySavingRef.current = true;
    await autoSaveInFlight.settled();
  };

  /**
   * What a failed save says: the server's reason for a refusal, as the toast showed it before, or
   * `fallback` for a save that got no answer, which is logged. Callers return `false` themselves: the
   * save did not go through.
   */
  const describeSaveFailure = (error: unknown, fallback: string): string => {
    if (!isAnsweredRefusal(error)) console.error(error);
    return getV3ApiErrorMessage(error, fallback);
  };

  // ENG-6783: the server refused an edit to a locked field; say why, with its details.
  const describeSaveRefusal = (errorMessage: string): string => {
    const lockDetails = parsePublishedLockErrorMessage(errorMessage);
    if (lockDetails === null) return errorMessage;
    // The same comparison the server made, rendered with the editor's translated explanations; the server's
    // own sentence (English, with internal IDs) is the fallback when this one finds nothing.
    const violations = [
      ...getPublishedLockViolations(persistedSurvey, localSurvey, { unlockedOptionTexts }),
      // ENG-3944: the order of a date question is locked by responses, not by the status.
      ...(responseCount > 0 ? getDateFormatLockViolations(survey, localSurvey) : []),
    ];
    return t("workspace.surveys.edit.published_survey_locked", {
      details: violations.length > 0 ? describeLockRefusal(violations, localSurvey, t) : lockDetails,
    });
  };

  const handleSurveySaveDraft = async (): Promise<boolean> => {
    // A draft is not checked against the schema, but the server keeps the previous Custom CSS when the draft's
    // fails, so say so up front.
    if (isCustomCssBlockingManualSave(customCssValidationStatus)) {
      onIssuesFound([getCustomCssIssue(t)], "draft");
      return false;
    }
    if (blockOnUnsavedSharedSegmentEdit()) return false;
    onSystemError(null);

    setIsSurveySaving(true);
    await waitOutAutoSave();
    const attempt = saveAttemptOrder.begin();

    try {
      const segment = await handleSegmentUpdate();
      clearSurveyLocalStorage();
      const savedSurvey = await saveSurveyDraft(buildDraftSurveyToPersist(localSurvey, segment));

      setIsSurveySaving(false);
      setLocalSurveyFromServer(savedSurvey);
      lastSavedSurveyRef.current = structuredClone(savedSurvey);
      onManualSave(savedSurvey);
      toast.success(t("workspace.surveys.edit.changes_saved"));
      isSuccessfullySavedRef.current = true;
      if (saveAttemptOrder.settle(attempt)) setAutoSaveFailure(null);
      router.refresh();
      return true;
    } catch (e) {
      setIsSurveySaving(false);
      // Recorded so an older tick that lands afterwards cannot report this draft as saved.
      saveAttemptOrder.settle(attempt);
      onSystemError(describeSaveFailure(e, getSystemErrorMessage()), isAnsweredRefusal(e));
      return false;
    } finally {
      isSurveySavingRef.current = false;
    }
  };

  const handleSurveySave = async (): Promise<boolean> => {
    // Ahead of the spinner: a click that cannot go through should report why, not appear to work.
    if (!checkSurvey(localSurvey.status)) return false;
    if (blockOnUnsavedSharedSegmentEdit()) return false;

    setIsSurveySaving(true);
    // Begun only once the request is about to go out: a save stopped by validation never raced anything.
    let attempt: number | undefined;

    try {
      // A copy without draft flags or legacy questions; the editor's survey is not mutated.
      const surveyToSave = buildSurveySavePayload(localSurvey);

      await waitOutAutoSave();
      attempt = saveAttemptOrder.begin();
      const segment = await handleSegmentUpdate();
      clearSurveyLocalStorage();
      // isSecondPublish is a transient save flag, not part of the survey — strip it so it
      // doesn't linger in editor state and get echoed back on the next update.
      const { isSecondPublish: _isSecondPublish, ...updatedSurvey } = await saveSurvey(
        withPageDates({ ...surveyToSave, segment }),
        unlockedOptionTexts
      );

      setIsSurveySaving(false);
      setLocalSurveyFromServer(updatedSurvey);
      lastSavedSurveyRef.current = structuredClone(updatedSurvey);
      onManualSave(updatedSurvey);
      toast.success(t("workspace.surveys.edit.changes_saved"));
      // Set flag to prevent beforeunload warning while the route re-renders
      isSuccessfullySavedRef.current = true;
      if (saveAttemptOrder.settle(attempt)) setAutoSaveFailure(null);
      // The route only marks the page for revalidation; unlike the server action it replaces, its
      // answer carries no re-rendered page, so the editor asks for one.
      router.refresh();

      return true;
    } catch (e) {
      setIsSurveySaving(false);
      if (attempt !== undefined) saveAttemptOrder.settle(attempt);
      onSystemError(
        describeSaveRefusal(describeSaveFailure(e, getSystemErrorMessage())),
        isAnsweredRefusal(e)
      );
      return false;
    } finally {
      isSurveySavingRef.current = false;
    }
  };

  const handleSaveAndGoBack = async () => {
    const isSurveySaved =
      localSurvey.status === "draft" ? await handleSurveySaveDraft() : await handleSurveySave();
    if (!isSurveySaved) {
      // The error shows in the bar behind the dialog; close the dialog (edits stay) so the author can reach it.
      setConfirmDialogOpen(false);
      return;
    }
    // Navigate explicitly rather than router.back(): the editor is often reached without an
    // in-app history entry behind it (new tab, pasted/bookmarked URL, hard reload), and back()
    // silently no-ops there — the survey saves but the editor never closes. The publish path
    // already navigates to the summary this way.
    //
    // Both branches navigate, but not to the same place, because the two callers arrive here from
    // different pages. The "Save & Close" button renders only for a non-draft, and its editor is
    // reached from the summary. A draft gets here only through the unsaved-changes dialog, opened
    // by the back arrow, and its editor is reached from the survey list — the list deliberately
    // never links a draft to /summary (see `linkHref` in `survey/list/components/survey-card.tsx`),
    // since a draft has no responses to summarise. So a draft closes to the list.
    router.push(
      localSurvey.status === "draft"
        ? `${workspaceBasePath}/surveys`
        : `${workspaceBasePath}/surveys/${localSurvey.id}/summary`
    );
  };

  const handleSurveyPublish = async () => {
    if (!checkSurvey("inProgress")) return;
    if (blockOnUnsavedSharedSegmentEdit()) return;

    isSurveyPublishingRef.current = true;
    setIsSurveyPublishing(true);

    try {
      const status = "inProgress";
      // `isSurveyPublishingRef` already holds new ticks off; wait out the one in flight.
      await autoSaveInFlight.settled();
      const segment = await handleSegmentUpdate();
      clearSurveyLocalStorage();

      const publishResult = await saveSurvey(
        withPageDates({ ...localSurvey, status, segment }),
        unlockedOptionTexts
      );

      // Publishing stays "in progress" until the editor unmounts: the summary page can take a while to
      // render for a large survey, and resetting here re-enabled Activate mid-navigation, inviting a
      // second publish.

      // When the user publishes their second survey, fire an in-app code action so a
      // Formbricks survey can be triggered from the dashboard. The flag is computed
      // server-side by the save, so there's no extra round-trip here.
      if (publishResult.isSecondPublish) {
        formbricks.track("second_survey_published").catch(() => undefined);
      }

      // Set flag to prevent beforeunload warning during navigation
      isSuccessfullySavedRef.current = true;
      router.push(
        getPublishedSurveyPath({
          workspaceId: workspace.id,
          surveyId: localSurvey.id,
          type: localSurvey.type,
        })
      );
    } catch (error) {
      isSurveyPublishingRef.current = false;
      setIsSurveyPublishing(false);
      onSystemError(
        describeSaveRefusal(describeSaveFailure(error, getSystemErrorMessage())),
        isAnsweredRefusal(error)
      );
    }
  };

  const handleSurveySchedule = async () => {
    // Scheduling lands on "paused", which is live enough to need a trigger.
    if (!checkSurvey("paused")) return;
    if (blockOnUnsavedSharedSegmentEdit()) return;

    isSurveyPublishingRef.current = true;
    setIsSurveyPublishing(true);

    try {
      const status = "paused";
      await autoSaveInFlight.settled();
      const segment = await handleSegmentUpdate();
      clearSurveyLocalStorage();

      await saveSurvey(withPageDates({ ...localSurvey, status, segment }), unlockedOptionTexts);

      // Stays in progress until the editor unmounts, as in handleSurveyPublish.
      isSuccessfullySavedRef.current = true;
      router.push(`${workspaceBasePath}/surveys/${localSurvey.id}/summary?scheduled=true`);
    } catch (error) {
      isSurveyPublishingRef.current = false;
      setIsSurveyPublishing(false);
      onSystemError(
        describeSaveRefusal(describeSaveFailure(error, getSystemErrorMessage())),
        isAnsweredRefusal(error)
      );
    }
  };

  const runActivation = () => (isPublishScheduled ? handleSurveySchedule() : handleSurveyPublish());

  // The same checks the activate path runs, done up front so the dialog never opens for a survey
  // that could not be activated anyway.
  const isReadyToActivate = (): boolean => {
    if (!checkSurvey(isPublishScheduled ? "paused" : "inProgress")) return false;
    return !blockOnUnsavedSharedSegmentEdit();
  };

  // After a refused publish the button says why it is off, and a click on it opens the list of errors.
  const isActivateBlocked = errorCount > 0;
  // Save and Save & Close on a live survey are refused by the same errors; a draft's save is not.
  const isSaveBlocked = isActivateBlocked && localSurvey.status !== "draft";
  const blockedButtonProps = (blocked: boolean) => ({
    "aria-disabled": blocked || undefined,
    className: cn(blocked && "cursor-not-allowed opacity-50"),
  });

  const handleActivateClick = () => {
    if (isActivateBlocked) {
      onBlockedClick();
      return;
    }
    if (
      !shouldAskWhoCanView({ gate: visibilityGate, access: surveyAccess, visibility: effectiveVisibility })
    ) {
      void runActivation();
      return;
    }
    if (isReadyToActivate()) setIsActivateDialogOpen(true);
  };

  const storeVisibilityForActivation = async (choice: TSurveyVisibility): Promise<TActivationStep> => {
    setIsChangingVisibility(true);
    try {
      await updateSurveyVisibility.mutateAsync({ surveyId: localSurvey.id, visibility: choice });
      onVisibilityChanged();
      return planActivation(choice, { ok: true });
    } catch (error) {
      const step = planActivation(choice, { ok: false, error });
      if (step.kind === "activate") {
        // The grant is stored but not in effect yet: the survey stays restricted until it settles.
        onVisibilityChanged();
      } else {
        toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
      }
      return step;
    } finally {
      setIsChangingVisibility(false);
    }
  };

  const handleActivateConfirm = async (choice: TSurveyVisibility) => {
    let step = planActivation(choice);
    if (step.kind === "change_visibility") step = await storeVisibilityForActivation(step.visibility);

    if (step.kind === "abort") {
      if (step.hideControls) handleVisibilityNotEnabled();
      return;
    }
    if (step.kind === "activate" && step.pending) {
      toast.success(t("workspace.surveys.visibility.visibility_update_pending"));
    }
    setIsActivateDialogOpen(false);
    await runActivation();
  };

  return (
    <>
      <EditorMenuBar
        back={isCxMode ? undefined : { onClick: handleBack }}
        prefix={workspace.name}
        nameInputProps={{
          // Controlled, so an undo of a rename shows in the input.
          value: localSurvey.name,
          onChange: (e) => {
            const updatedSurvey = { ...localSurvey, name: e.target.value };
            setLocalSurvey(updatedSurvey);
          },
          // With Collaborate next to it, the input is sized to the name (so the button sits right after
          // it) and widens while editing; browsers without field-sizing keep the input's default width.
          className: canManageVisibility
            ? "field-sizing-content w-auto max-w-72 min-w-16 focus:max-w-md focus:min-w-72"
            : undefined,
          "aria-label": t("workspace.surveys.rename_survey_placeholder"),
        }}
        afterName={
          canManageVisibility && (
            <Button size="sm" variant="secondary" onClick={() => setIsCollaborateModalOpen(true)}>
              <UsersIcon />
              {t("common.collaborate")}
            </Button>
          )
        }>
        <AutoSaveIndicator
          isDraft={localSurvey.status === "draft"}
          // Scheduled drafts are not auto-saved (the interval is torn down), so the badge says paused.
          isScheduled={isPublishScheduled}
          lastSaved={lastAutoSaved}
          failure={autoSaveFailure}
          // CX mode hides the manual save, so the badge must not suggest one.
          canSaveManually={!isCxMode}
        />
        <div className="flex items-center">
          <TooltipRenderer tooltipContent={t("common.undo")}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-slate-500"
              aria-label={t("common.undo")}
              disabled={!history.canUndo}
              onClick={history.undo}>
              <Undo2Icon />
            </Button>
          </TooltipRenderer>
          <TooltipRenderer tooltipContent={t("common.redo")}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-slate-500"
              aria-label={t("common.redo")}
              disabled={!history.canRedo}
              onClick={history.redo}>
              <Redo2Icon />
            </Button>
          </TooltipRenderer>
        </div>
        {errorBadge}
        {!isStorageConfigured && (
          <div>
            <Alert variant="warning" size="small" alertRole="status">
              <AlertTitle>{t("common.storage_not_configured")}</AlertTitle>
              <AlertButton className="flex items-center justify-center">
                <a
                  className="flex h-full w-full items-center justify-center bg-white!"
                  href="https://formbricks.com/docs/self-hosting/configuration/file-uploads"
                  target="_blank"
                  rel="noopener noreferrer">
                  <span>{t("common.learn_more")}</span>
                </a>
              </AlertButton>
            </Alert>
          </div>
        )}
        {!isCxMode && (
          <ErrorBlockedTooltip
            blocked={isSaveBlocked}
            message={t("workspace.surveys.edit.issue_save_blocked_tooltip")}>
            <Button
              data-save-button
              disabled={isSurveySaving}
              variant="secondary"
              size="sm"
              loading={isSurveySaving}
              {...blockedButtonProps(isSaveBlocked)}
              onClick={() => {
                if (isSaveBlocked) return onBlockedClick();
                return localSurvey.status === "draft" ? handleSurveySaveDraft() : handleSurveySave();
              }}
              type="submit">
              {localSurvey.status === "draft" ? draftSaveLabel : t("common.save")}
            </Button>
          </ErrorBlockedTooltip>
        )}
        {localSurvey.status !== "draft" && (
          <ErrorBlockedTooltip
            blocked={isSaveBlocked}
            message={t("workspace.surveys.edit.issue_save_blocked_tooltip")}>
            <Button
              disabled={isSurveySaving}
              size="sm"
              loading={isSurveySaving}
              {...blockedButtonProps(isSaveBlocked)}
              className={cn("mr-3", blockedButtonProps(isSaveBlocked).className)}
              onClick={() => (isSaveBlocked ? onBlockedClick() : handleSaveAndGoBack())}>
              {t("workspace.surveys.edit.save_and_close")}
            </Button>
          </ErrorBlockedTooltip>
        )}
        {localSurvey.status === "draft" && audiencePrompt && !isLinkSurvey && (
          <Button
            size="sm"
            onClick={() => {
              setAudiencePrompt(false);
              setActiveId("settings");
            }}>
            {t("workspace.surveys.edit.continue_to_settings")}
            <SettingsIcon />
          </Button>
        )}
        {/* Always display Publish button for link surveys for better CR */}
        {localSurvey.status === "draft" && (!audiencePrompt || isLinkSurvey) && (
          <ErrorBlockedTooltip
            blocked={isActivateBlocked}
            message={t("workspace.surveys.edit.issue_activate_blocked_tooltip")}>
            <Button
              size="sm"
              disabled={isSurveySaving || isVisibilityRefreshing}
              loading={isSurveyPublishing}
              {...blockedButtonProps(isActivateBlocked)}
              onClick={handleActivateClick}>
              {draftPrimaryLabel}
            </Button>
          </ErrorBlockedTooltip>
        )}
      </EditorMenuBar>
      <AlertDialog
        headerText={t("workspace.surveys.edit.confirm_survey_changes")}
        open={isConfirmDialogOpen}
        setOpen={setConfirmDialogOpen}
        mainText={t("workspace.surveys.edit.unsaved_changes_warning")}
        confirmBtnLabel={localSurvey.status === "draft" ? draftSaveLabel : t("common.save")}
        declineBtnLabel={t("common.discard")}
        declineBtnVariant="destructive"
        onDecline={() => {
          setConfirmDialogOpen(false);
          router.back();
        }}
        onConfirm={handleSaveAndGoBack}
      />
      {canManageVisibility && (
        <>
          <CollaborateModal
            open={isCollaborateModalOpen}
            setOpen={setIsCollaborateModalOpen}
            surveyId={localSurvey.id}
            workspaceName={workspace.name}
            onVisibilityChanged={onVisibilityChanged}
            onVisibilityNotEnabled={handleVisibilityNotEnabled}
          />
          <ActivateDialog
            open={isActivateDialogOpen}
            setOpen={setIsActivateDialogOpen}
            workspaceName={workspace.name}
            author={restrictedAuthor}
            isScheduling={isPublishScheduled}
            isSubmitting={isChangingVisibility || isSurveyPublishing}
            onConfirm={(choice) => void handleActivateConfirm(choice)}
          />
        </>
      )}
    </>
  );
};
