"use client";

import type { TFunction } from "i18next";
import { useAtomValue } from "jotai";
import { PlayIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { type TWorkflowResponseCompletedTriggerNode, WEBHOOK_PAYLOAD_MAX_BYTES } from "@formbricks/workflows";
import { WorkflowAlert } from "@/modules/ee/workflows/components/workflow-alert";
import { useStoredTestPayload } from "@/modules/ee/workflows/hooks/use-stored-test-payload";
import { useWorkflowWebhook } from "@/modules/ee/workflows/hooks/use-workflow-webhook";
import { getWorkflowApiErrorMessage } from "@/modules/ee/workflows/lib/api-error";
import { getTestRunPayload } from "@/modules/ee/workflows/lib/test-run";
import {
  type TWorkflowTestRunFailure,
  testFormFocusRequestAtom,
} from "@/modules/ee/workflows/state/test-run";
import { Button } from "@/modules/ui/components/button";
import { TestRunPayloadEditor } from "./test-run-payload-editor";
import { useTestRunResponsePicker } from "./test-run-response-picker";

type TTestRunControls = {
  isRunning: boolean;
  isPickingResponse: boolean;
  failure: TWorkflowTestRunFailure | null;
  error: unknown;
  startTestRun: (responseId?: string) => Promise<void>;
};

// Literal `t()` calls per failure so the translation scanner sees every key.
const describeFailure = (failure: TWorkflowTestRunFailure, error: unknown, t: TFunction): string => {
  switch (failure) {
    case "no_trigger":
      return t("workspace.workflows.test_run_failed_no_trigger");
    case "response_unavailable":
      return t("workspace.workflows.test_run_failed_response_unavailable");
    case "archived":
      return t("workspace.workflows.test_run_failed_archived");
    case "no_payload":
      return t("workspace.workflows.test_run_failed_no_payload");
    case "invalid_payload":
      return t("workspace.workflows.test_run_failed_invalid_payload");
    case "payload_too_large":
      return t("workspace.workflows.test_run_failed_payload_too_large", {
        size: WEBHOOK_PAYLOAD_MAX_BYTES / 1024,
      });
    case "not_executable":
      return t("workspace.workflows.test_run_failed_not_executable");
    case "unsaved":
      return t("workspace.workflows.test_run_failed_unsaved");
    case "other":
      return getWorkflowApiErrorMessage(error, t("workspace.workflows.test_run_failed"));
  }
  const exhaustiveCheck: never = failure;
  return exhaustiveCheck;
};

/** The Webhook workflow's test input: the payload a Test run sends, kept in this browser. */
const WebhookTestInput = ({
  workflowId,
  hasSavedTrigger,
  runButton,
}: Readonly<{ workflowId: string; hasSavedTrigger: boolean; runButton: ReactNode }>) => {
  const [storedPayload, setStoredPayload] = useStoredTestPayload(workflowId);
  const webhook = useWorkflowWebhook({ workflowId, enabled: hasSavedTrigger });
  const testPayload = getTestRunPayload({
    stored: storedPayload,
    sample: webhook.data?.sample?.payload ?? null,
  });
  return (
    <TestRunPayloadEditor
      text={testPayload.text}
      source={testPayload.source}
      canReset={testPayload.canReset}
      onChange={setStoredPayload}
      onReset={() => setStoredPayload(null)}
      runButton={runButton}
    />
  );
};

// `focusVisible` (Chrome, Edge, Firefox, Safari 18.4+) isn't in every DOM typing yet.
const SHOW_FOCUS_RING: FocusOptions & { focusVisible?: boolean } = { focusVisible: true };

/**
 * The test form in the popover under the header's Test (review point 3): the test input (a Response
 * completed workflow's response to test with, or a Webhook workflow's payload) and "Run test", and why
 * a run didn't start. "Run test" takes the focus when the popover opens; the result opens in Runs.
 */
export const WorkflowTestForm = ({
  workflowId,
  locale,
  triggerKind,
  responseTrigger,
  hasSavedWebhookTrigger,
  testRun,
}: Readonly<{
  workflowId: string;
  locale: string;
  triggerKind: "webhook" | "response" | "schedule" | "none" | null;
  responseTrigger: TWorkflowResponseCompletedTriggerNode | null;
  hasSavedWebhookTrigger: boolean;
  testRun: TTestRunControls;
}>) => {
  const { t } = useTranslation();
  const focusRequest = useAtomValue(testFormFocusRequestAtom);
  const runTestRef = useRef<HTMLButtonElement>(null);
  const {
    picker: responsePicker,
    selectedResponseId,
    loadMore,
    surveyName,
  } = useTestRunResponsePicker({
    open: true,
    workflowId,
    trigger: responseTrigger,
    locale,
  });
  const isResponseTrigger = triggerKind === "response";
  const canStart = !testRun.isRunning && (!isResponseTrigger || selectedResponseId !== null);

  // The header's Test opened the form: once it shows, "Run test" takes the focus, with its focus
  // ring. A focus moved by script after a mouse click isn't `:focus-visible` unless asked for.
  useEffect(() => {
    if (focusRequest === 0) return undefined;
    const handle = requestAnimationFrame(() => runTestRef.current?.focus(SHOW_FOCUS_RING));
    return () => cancelAnimationFrame(handle);
  }, [focusRequest]);

  const runTestButton = (
    <Button
      ref={runTestRef}
      size="sm"
      loading={testRun.isRunning}
      disabled={!canStart}
      onClick={() => void testRun.startTestRun(selectedResponseId ?? undefined)}>
      <PlayIcon />
      {t("workspace.workflows.runs_run_test")}
    </Button>
  );

  return (
    <section
      aria-label={
        isResponseTrigger
          ? t("workspace.workflows.test_choose_response")
          : t("workspace.workflows.test_check_payload")
      }
      className="flex flex-col gap-3 bg-white">
      {isResponseTrigger ? (
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold text-slate-900">
            {t("workspace.workflows.test_choose_response")}
          </h3>
          <p className="text-xs text-slate-500">
            {surveyName
              ? t("workspace.workflows.test_choose_response_from_survey", { surveyName })
              : t("workspace.workflows.test_choose_response_description")}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold text-slate-900">
            {t("workspace.workflows.test_check_payload")}
          </h3>
          <p className="text-xs text-slate-500">{t("workspace.workflows.test_check_payload_description")}</p>
        </div>
      )}
      {triggerKind === "webhook" ? (
        <WebhookTestInput
          workflowId={workflowId}
          hasSavedTrigger={hasSavedWebhookTrigger}
          runButton={runTestButton}
        />
      ) : null}
      {isResponseTrigger ? (
        <>
          {responsePicker}
          <div className="flex items-center justify-between gap-2">
            {loadMore ?? <span />}
            {runTestButton}
          </div>
        </>
      ) : null}
      {testRun.failure ? (
        <WorkflowAlert variant="error">{describeFailure(testRun.failure, testRun.error, t)}</WorkflowAlert>
      ) : null}
    </section>
  );
};
