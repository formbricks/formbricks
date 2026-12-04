"use client";

import { useAtomValue, useStore } from "jotai";
import { FlaskConicalIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { isResponseCompletedTrigger } from "@formbricks/workflows";
import { WorkflowTestForm } from "@/modules/ee/workflows/components/runs/workflow-test-form";
import type { useWorkflowTestRun } from "@/modules/ee/workflows/hooks/use-workflow-test-run";
import { getTestInputKind } from "@/modules/ee/workflows/lib/runs-view";
import { hasSavedWebhookTrigger } from "@/modules/ee/workflows/lib/workflow-samples";
import { workflowAtom, workflowDefinitionAtom } from "@/modules/ee/workflows/state/editor";
import {
  closeTestFormAtom,
  isTestFormShownAtom,
  openTestFormAtom,
} from "@/modules/ee/workflows/state/test-run";
import { Button } from "@/modules/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";

/**
 * The header's Test (review point 3): opens the test form in a popover right under it, on either tab,
 * instead of switching to Runs. "Run test" there starts the run; its result opens in Runs and the
 * popover closes once it comes back. A refusal stays in the popover, next to what to fix.
 */
export const WorkflowTestPopover = ({
  workflowId,
  isReadOnly,
  testRun,
}: Readonly<{
  workflowId: string;
  isReadOnly: boolean;
  testRun: ReturnType<typeof useWorkflowTestRun>;
}>) => {
  const { t, i18n } = useTranslation();
  const store = useStore();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const workflow = useAtomValue(workflowAtom);
  const definition = useAtomValue(workflowDefinitionAtom);
  const isOpen = useAtomValue(isTestFormShownAtom);

  const triggerKind = getTestInputKind(definition);
  const trigger = definition?.trigger ?? null;
  const canTest = !isReadOnly && workflow?.status !== "archived" && triggerKind !== "none";

  // A run that came back is shown in Runs: the popover has done its job.
  const lastRunIdRef = useRef(testRun.runId);
  useEffect(() => {
    if (!testRun.runId || testRun.runId === lastRunIdRef.current) return;
    lastRunIdRef.current = testRun.runId;
    store.set(closeTestFormAtom);
  }, [testRun.runId, store]);

  // A Schedule workflow's Test run asks for nothing (ENG-7769 mock): one click runs it.
  if (triggerKind === "schedule") {
    return (
      <Button
        variant="secondary"
        size="sm"
        disabled={!canTest}
        loading={testRun.isRunning}
        onClick={() => void testRun.startTestRun()}>
        <FlaskConicalIcon />
        {t("workspace.workflows.test")}
      </Button>
    );
  }

  return (
    <Popover
      open={canTest && isOpen}
      onOpenChange={(open) => store.set(open ? openTestFormAtom : closeTestFormAtom)}>
      <PopoverTrigger asChild disabled={!canTest}>
        {/* Secondary on purpose: the status menu stays the one primary control (ED8). */}
        <Button variant="secondary" size="sm" disabled={!canTest}>
          <FlaskConicalIcon />
          {t("workspace.workflows.test")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 bg-white p-4">
        <WorkflowTestForm
          workflowId={workflowId}
          locale={locale}
          triggerKind={triggerKind}
          responseTrigger={trigger && isResponseCompletedTrigger(trigger) ? trigger : null}
          hasSavedWebhookTrigger={hasSavedWebhookTrigger(workflow)}
          testRun={testRun}
        />
      </PopoverContent>
    </Popover>
  );
};
