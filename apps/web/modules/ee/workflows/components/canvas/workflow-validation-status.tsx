"use client";

import { useAtomValue } from "jotai";
import { CheckIcon, TriangleAlertIcon } from "lucide-react";
import { useParams } from "next/navigation";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type TWorkflowInviteSurveyFacts, isResponseCompletedTrigger } from "@formbricks/workflows";
import { cn } from "@/lib/cn";
import { useWorkflowEmailAuthoringContext } from "@/modules/ee/workflows/components/workflow-email-authoring-context";
import { useCreateInviteSurveys } from "@/modules/ee/workflows/hooks/use-create-invite-survey";
import {
  useWorkflowSurveyEndings,
  useWorkflowSurveyOptions,
} from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import { summarizeValidationProblems, trackWorkflowEvent } from "@/modules/ee/workflows/lib/analytics";
import { WORKFLOW_CLIENT_EVENTS } from "@/modules/ee/workflows/lib/analytics-events";
import {
  getCreateInviteSurveyValidationProblems,
  toInviteSurveyFacts,
} from "@/modules/ee/workflows/lib/create-invite-panel";
import {
  deriveTriggerEndingProblems,
  isSurveyVisibilityEnabledAtom,
  workflowAtom,
  workflowDefinitionAtom,
  workflowValidationProblemsAtom,
} from "@/modules/ee/workflows/state/editor";
import { isRestrictedSurveyPick } from "@/modules/survey/visibility/lib/outbound";
import { WorkflowValidationProblemsDialog } from "../workflow-validation-problems-dialog";

// Same pill geometry as the Badge component (which only renders plain text, hence hand-rolled
// here: both states carry an icon and the invalid one is a real button).
const PILL_CLASS_NAME =
  "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium";

/**
 * Always-on validation state for the loaded workflow, floating in the canvas's bottom-right
 * corner (the canvas controls own bottom-center). Valid renders as a passive badge; problems
 * render as a real button that opens the problems dialog. There is no manual trigger — the
 * problem list recomputes live on every edit via workflowValidationProblemsAtom.
 */
export const WorkflowValidationStatus = () => {
  const { t } = useTranslation();
  const workflow = useAtomValue(workflowAtom);
  const definition = useAtomValue(workflowDefinitionAtom);
  const atomProblems = useAtomValue(workflowValidationProblemsAtom);
  const [isProblemsDialogOpen, setIsProblemsDialogOpen] = useState(false);

  // The ending-cards check is the one readiness rule that needs server data (the bound survey's
  // current endings), so it is merged here at the component level — query results stay in the
  // TanStack cache, never mirrored into Jotai. Consequence: the header's Enable gate
  // (workflowValidityAtom.isReady) deliberately excludes ending problems; the server's enable
  // pre-flight still rejects stale endings.
  const trigger = isResponseCompletedTrigger(definition?.trigger) ? definition.trigger : null;
  const endingsQuery = useWorkflowSurveyEndings(trigger?.config.surveyId ?? null);
  // Only a successfully RESOLVED endings list may flag a problem. While the query is loading,
  // disabled (no trigger/survey), or errored (e.g. a read-only viewer's 403, an unbound survey's
  // 404), the check is skipped silently — unknown must never render as an error.
  const endingProblems =
    trigger && endingsQuery.isSuccess
      ? deriveTriggerEndingProblems(
          trigger.config.endingCardIds,
          endingsQuery.endings.map((ending) => ending.id)
        )
      : [];
  const createInviteProblems = useCreateInviteSurveyProblems();
  const problems = [
    ...atomProblems,
    ...endingProblems,
    // A step the live checks already flag is listed once.
    ...createInviteProblems.filter((problem) => !atomProblems.some((other) => other.field === problem.field)),
  ];

  // Nothing to report until the editor is hydrated.
  if (!workflow) return null;

  return (
    // Polite live region so validity flips are announced without interrupting the user's editing.
    <div className="absolute right-4 bottom-4 z-10" aria-live="polite">
      {problems.length === 0 ? (
        // Deliberately quiet: valid is the steady state, so the pill matches the neutral canvas
        // chrome and only the check carries a soft green accent — attention belongs to problems.
        <span className={cn(PILL_CLASS_NAME, "cursor-default border-slate-200 bg-white text-slate-600")}>
          <CheckIcon className="size-3.5 text-green-600" aria-hidden="true" />
          {t("workspace.workflows.validation_status_valid")}
        </span>
      ) : (
        // Problems while drafting are unfinished setup, not failure — amber (the Badge "warning"
        // tokens), never red, and "problems" (the dialog's own word), never "errors".
        <button
          type="button"
          aria-haspopup="dialog"
          className={cn(
            PILL_CLASS_NAME,
            "border-amber-200 bg-amber-100 text-amber-800 transition-colors hover:bg-amber-200",
            "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden"
          )}
          onClick={() => {
            trackWorkflowEvent(
              WORKFLOW_CLIENT_EVENTS.validationProblemsViewed,
              summarizeValidationProblems(problems)
            );
            setIsProblemsDialogOpen(true);
          }}>
          <TriangleAlertIcon className="size-3.5" aria-hidden="true" />
          {t("workspace.workflows.validation_problems_count", { count: problems.length })}
        </button>
      )}
      <WorkflowValidationProblemsDialog
        open={isProblemsDialogOpen}
        onOpenChange={setIsProblemsDialogOpen}
        problems={problems}
      />
    </div>
  );
};

/**
 * The Create invite survey checks Enable runs (a field removed or locked, a link parameter named like a
 * field, an archived or restricted survey). They need each step's survey from the server, so they are
 * merged here like the ending check, from the cache entries the step's panel reads.
 */
const useCreateInviteSurveyProblems = () => {
  const params = useParams<{ workspaceId: string }>();
  const definition = useAtomValue(workflowDefinitionAtom);
  const isSurveyVisibilityEnabled = useAtomValue(isSurveyVisibilityEnabledAtom);
  const isContactsEnabled = useWorkflowEmailAuthoringContext()?.isContactsEnabled ?? false;
  const surveyOptions = useWorkflowSurveyOptions(params?.workspaceId ?? "");
  const [now] = useState(() => new Date());
  const surveyIds = (definition?.nodes ?? []).flatMap((node) =>
    node.type === "action" && node.actionType === "create_invite" ? [node.config.surveyId] : []
  );
  const surveys = useCreateInviteSurveys(surveyIds);

  return useMemo(() => {
    const facts = new Map<string, TWorkflowInviteSurveyFacts>();
    for (const [surveyId, survey] of surveys) {
      const listed = surveyOptions.options.find((option) => option.id === surveyId);
      facts.set(
        surveyId,
        toInviteSurveyFacts(
          survey,
          Boolean(listed) && isRestrictedSurveyPick(isSurveyVisibilityEnabled, listed!, [])
        )
      );
    }
    return getCreateInviteSurveyValidationProblems(definition, facts, { isContactsEnabled, now });
  }, [definition, surveys, surveyOptions.options, isSurveyVisibilityEnabled, isContactsEnabled, now]);
};
