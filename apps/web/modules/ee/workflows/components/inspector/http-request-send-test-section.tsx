"use client";

import type { TFunction } from "i18next";
import { SendIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type TWorkflowHttpRequestActionNode,
  type TWorkflowTestRequestResult,
  WORKFLOW_HTTP_RUN_LIMITS,
} from "@formbricks/workflows";
import { cn } from "@/lib/cn";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useSendTestRequest } from "@/modules/ee/workflows/hooks/use-send-test-request";
import {
  type TTestRequestBlocker,
  buildTestRequestInput,
  formatResponseBody,
  getTestRequestBlocker,
} from "@/modules/ee/workflows/lib/http-request-panel";
import { readStoredTestPayload } from "@/modules/ee/workflows/lib/webhook-trigger-panel";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { CodeBlock } from "@/modules/ui/components/code-block";
import { InfoTooltipContent } from "@/modules/ui/components/info-tooltip";
import { Tooltip, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";

// Literal `t()` calls per blocker so the translation scanner sees every key.
const describeBlocker = (blocker: TTestRequestBlocker, t: TFunction): string => {
  switch (blocker) {
    case "url":
      return t("workspace.workflows.http_request_test_needs_url");
    case "body_method":
      return t("workspace.workflows.http_request_test_body_wrong_method");
    case "body_json":
      return t("workspace.workflows.http_request_test_needs_json_body");
    case "secret_value":
      return t("workspace.workflows.http_request_test_needs_secret");
  }
  const exhaustiveCheck: never = blocker;
  return exhaustiveCheck;
};

export const SendTestRequestSection = ({
  node,
  workflowId,
}: {
  readonly node: TWorkflowHttpRequestActionNode;
  readonly workflowId: string;
}) => {
  const { t } = useTranslation();
  const sendTestRequest = useSendTestRequest({ workflowId, stepId: node.id });
  const [result, setResult] = useState<TWorkflowTestRequestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = () => {
    setError(null);
    sendTestRequest.mutate(buildTestRequestInput(node.config, readStoredTestPayload(workflowId)), {
      onSuccess: setResult,
      onError: (cause) => {
        setResult(null);
        setError(getV3ApiErrorMessage(cause, t("workspace.workflows.http_request_test_failed")));
      },
    });
  };

  // Disabled until the request could run, with what's missing in the Flow editor's dark tooltip.
  const blocker = getTestRequestBlocker(node.config);
  const blockerId = useId();
  const response = result?.response ?? null;
  const responseText = response === null ? null : formatResponseBody(response.body);

  return (
    <section className="flex flex-col gap-2">
      <TooltipProvider delayDuration={80}>
        <Tooltip open={blocker ? undefined : false}>
          <TooltipTrigger asChild>
            {/* aria-disabled, not disabled, while something is missing: the button stays focusable, so
                keyboard focus opens the tooltip that says what is missing. */}
            <Button
              type="button"
              variant="secondary"
              className={cn("w-fit", blocker && "cursor-not-allowed opacity-50")}
              loading={sendTestRequest.isPending}
              disabled={sendTestRequest.isPending}
              aria-disabled={blocker !== null}
              aria-describedby={blocker ? blockerId : undefined}
              onClick={() => {
                if (!blocker) send();
              }}>
              <SendIcon />
              {t("workspace.workflows.http_request_send_test")}
            </Button>
          </TooltipTrigger>
          {blocker ? <InfoTooltipContent>{describeBlocker(blocker, t)}</InfoTooltipContent> : null}
        </Tooltip>
      </TooltipProvider>
      {blocker ? (
        <span id={blockerId} className="sr-only">
          {describeBlocker(blocker, t)}
        </span>
      ) : null}
      <p className="text-xs text-slate-500">
        {t("workspace.workflows.http_request_send_test_help", {
          seconds: WORKFLOW_HTTP_RUN_LIMITS.testRequestTimeoutMs / 1000,
        })}
      </p>
      {error ? (
        <Alert variant="error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {result && !response ? (
        <Alert variant="error">
          <AlertDescription>
            {result.error ?? t("workspace.workflows.http_request_test_no_answer")}
          </AlertDescription>
        </Alert>
      ) : null}
      {response ? (
        <div className="ph-no-capture flex flex-col gap-1">
          <p className="text-xs font-medium text-slate-700">
            {t("workspace.workflows.http_request_test_response", { status: response.status })}
          </p>
          <div className="max-h-64 overflow-auto">
            <CodeBlock
              language={typeof response.body === "string" ? "text" : "json"}
              noMargin
              showCopyToClipboard>
              {responseText ?? ""}
            </CodeBlock>
          </div>
          {response.bodyTruncated ? (
            <p className="text-xs text-slate-500">{t("workspace.workflows.http_request_test_truncated")}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
};
