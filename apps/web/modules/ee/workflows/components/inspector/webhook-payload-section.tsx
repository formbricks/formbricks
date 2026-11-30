"use client";

import {
  CircleCheckIcon,
  CircleHelpIcon,
  ClipboardPasteIcon,
  CopyIcon,
  InboxIcon,
  PencilIcon,
  RotateCcwIcon,
  SaveIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { type TWorkflowWebhookResource, detectWebhookVariables } from "@formbricks/workflows";
import { cn } from "@/lib/cn";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import {
  useCallerIpLabel,
  usePasteErrorMessage,
  useRelativeTime,
  useTimeIfToday,
  useTypeLabel,
} from "@/modules/ee/workflows/components/inspector/webhook-trigger-labels";
import { WorkflowFieldError } from "@/modules/ee/workflows/components/inspector/workflow-field";
import { JsonEditor } from "@/modules/ee/workflows/components/json-editor/json-editor";
import { useJsonSampleDraft } from "@/modules/ee/workflows/hooks/use-json-sample-draft";
import { useStoredTestPayload } from "@/modules/ee/workflows/hooks/use-stored-test-payload";
import { useWorkflowWebhookMutations } from "@/modules/ee/workflows/hooks/use-workflow-webhook";
import { formatCallerIp } from "@/modules/ee/workflows/lib/caller-ip";
import {
  diffVariableListRows,
  formatPayload,
  haveDifferentFields,
  maskWebhookSecretUrl,
  parsePastedSample,
  toVariableListRows,
} from "@/modules/ee/workflows/lib/webhook-trigger-panel";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { InfoTooltipRenderer } from "@/modules/ui/components/info-tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { TabToggle } from "@/modules/ui/components/tab-toggle";

const EXAMPLE_BODY = '{"customer":{"email":"jane@example.com"}}';

export type TPayloadView = "variables" | "json";
type TExpectedPayload = NonNullable<TWorkflowWebhookResource["sample"]>;
type TLastCall = NonNullable<TWorkflowWebhookResource["lastCall"]>;

const buildCurl = (url: string) =>
  `curl -X POST "${url}" \\\n  -H "Content-Type: application/json" \\\n  -d '${EXAMPLE_BODY}'`;

/**
 * A newer call worth offering: it arrived after the expected payload was set and has different fields
 * (a field added, removed or of another type). New values in the same fields change no Variable.
 */
const isNewerDifferentCall = (
  lastCall: TLastCall | null,
  sample: TExpectedPayload,
  dismissedCallAt: string | null
): lastCall is TLastCall =>
  lastCall !== null &&
  lastCall.receivedAt !== dismissedCallAt &&
  Date.parse(lastCall.receivedAt) > Date.parse(sample.updatedAt) &&
  haveDifferentFields(sample.variables, lastCall.variables);

/** A compact two-option switch, styled like the app's TabToggle but sized for a card header. */
export const ViewSwitch = ({
  value,
  onChange,
}: Readonly<{
  value: TPayloadView;
  onChange: (next: TPayloadView) => void;
}>) => {
  const { t } = useTranslation();
  const name = useId();
  const options: { value: TPayloadView; label: string }[] = [
    { value: "variables", label: t("workspace.workflows.webhook_payload_view_variables") },
    { value: "json", label: t("workspace.workflows.webhook_payload_view_json") },
  ];
  return (
    <div
      role="radiogroup"
      aria-label={t("workspace.workflows.webhook_payload_view")}
      className="flex shrink-0 rounded-md bg-slate-100 p-0.5">
      {/* Native radios, as TabToggle has them: arrow keys move between the two views. */}
      {options.map((option) => (
        <label
          key={option.value}
          className={cn(
            "cursor-pointer rounded px-2 py-0.5 text-xs text-slate-600 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-dark/50",
            value === option.value && "bg-white font-medium text-slate-900 shadow-xs"
          )}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="sr-only"
          />
          {option.label}
        </label>
      ))}
    </div>
  );
};

/** The card header: what the expected payload is, then the view switch or the "Required" tag. */
/** The expected payload's card: the shared step-panel card, its body edge to edge for the states below. */
const PayloadCard = ({ aside, children }: Readonly<{ aside: ReactNode; children: ReactNode }>) => {
  const { t } = useTranslation();
  return (
    <InspectorCard
      title={t("workspace.workflows.webhook_expected_payload")}
      description={t("workspace.workflows.webhook_expected_payload_inferred")}
      aside={aside}
      headerDivider={false}
      bodyClassName="gap-0 p-0">
      {children}
    </InspectorCard>
  );
};

const RequiredTag = () => {
  const { t } = useTranslation();
  return (
    <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
      {t("workspace.workflows.webhook_expected_payload_required")}
    </span>
  );
};

/** A blue notice about a received call, with the actions it offers. */
export const CallNotice = ({ message, children }: Readonly<{ message: string; children: ReactNode }>) => (
  <div className="flex flex-col gap-2 border-t border-blue-100 bg-blue-50 px-3 py-2.5">
    <p className="flex items-start gap-1.5 text-xs text-blue-900">
      <InboxIcon className="mt-px size-3.5 shrink-0" aria-hidden />
      {message}
    </p>
    <div className="flex flex-wrap gap-2">{children}</div>
  </div>
);

/** The Variables inferred from a payload; lists are shown as not supported yet. */
export const VariableRows = ({ variables }: Readonly<{ variables: TExpectedPayload["variables"] }>) => {
  const { t } = useTranslation();
  const typeLabel = useTypeLabel();
  const rows = toVariableListRows(variables);
  if (rows.length === 0) {
    return (
      <p className="px-3 py-3 text-xs text-slate-500">
        {t("workspace.workflows.webhook_payload_no_variables")}
      </p>
    );
  }
  return (
    <>
      <ul className="flex flex-col divide-y divide-slate-100">
        {rows.map((row) => (
          <li
            key={row.path}
            className={cn(
              "flex items-center justify-between gap-2 px-3 py-1.5 text-xs",
              row.isSupported ? "text-slate-800" : "text-slate-400"
            )}>
            <span className="truncate font-mono">{row.name}</span>
            <span
              className={cn(
                "shrink-0 rounded-full border px-1.5 py-0.5",
                row.isSupported ? "border-slate-200 text-slate-600" : "border-slate-100 text-slate-400"
              )}>
              {row.isSupported
                ? typeLabel(row.typeLabel)
                : `${typeLabel(row.typeLabel)} · ${t("workspace.workflows.variable_not_supported_yet")}`}
            </span>
          </li>
        ))}
      </ul>
      {variables.truncated ? (
        <p className="border-t border-slate-100 px-3 py-2 text-xs text-slate-500">
          {t("workspace.workflows.variable_picker_truncated", { count: rows.length })}
        </p>
      ) : null}
    </>
  );
};

/** The example request (curl to the masked Secret URL), shown in the help popover. Copy puts the real URL on the clipboard. */
const ExampleRequest = ({ url }: Readonly<{ url: string }>) => {
  const { t } = useTranslation();
  const copyCurl = async () => {
    try {
      await navigator.clipboard.writeText(buildCurl(url));
      toast.success(t("workspace.workflows.webhook_curl_copied"));
    } catch {
      toast.error(t("workspace.workflows.webhook_url_copy_failed"));
    }
  };
  return (
    <div className="ph-no-capture relative w-full rounded-md bg-slate-900 text-left">
      <pre className="py-2.5 pr-10 pl-3 font-mono text-[11px] leading-5 break-all whitespace-pre-wrap text-slate-100">
        {buildCurl(maskWebhookSecretUrl(url))}
      </pre>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="absolute top-1 right-1 text-slate-300 hover:bg-slate-800 hover:text-white"
        aria-label={t("workspace.workflows.webhook_curl_copy")}
        onClick={() => void copyCurl()}>
        <CopyIcon />
      </Button>
    </div>
  );
};

/**
 * Waits for the first call. Sending a real example request is the path we nudge towards: nobody
 * hand-writes a payload, so pasting one is the fallback below it.
 */
const WaitingForPayload = ({ url }: Readonly<{ url: string }>) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-end">
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-slate-500"
              aria-label={t("workspace.workflows.webhook_example_request_show")}>
              <CircleHelpIcon />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-96 p-3">
            <p className="mb-2 text-xs font-medium text-slate-700">
              {t("workspace.workflows.webhook_example_request")}
            </p>
            <ExampleRequest url={url} />
          </PopoverContent>
        </Popover>
      </div>
      <div className="flex flex-col items-center gap-3 rounded-lg bg-slate-50 px-4 py-6 text-center">
        <span className="relative flex size-4" aria-hidden>
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-slate-400 opacity-75" />
          <span className="relative inline-flex size-4 rounded-full bg-slate-500" />
        </span>
        <div>
          <p className="text-sm font-medium text-slate-800">
            {t("workspace.workflows.webhook_waiting_title")}
          </p>
          <p className="text-xs text-slate-500">{t("workspace.workflows.webhook_waiting_description")}</p>
        </div>
      </div>
    </div>
  );
};

const OrDivider = () => {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 text-xs text-slate-400">
      <span className="h-px flex-1 bg-slate-200" />
      {t("common.or")}
      <span className="h-px flex-1 bg-slate-200" />
    </div>
  );
};

/** Before anything is set or received: wait for an example request, or paste a payload. */
const WaitingForCall = ({
  url,
  canSetSample,
  onWrite,
}: Readonly<{
  url: string;
  canSetSample: boolean;
  onWrite: () => void;
}>) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3 border-t border-slate-100 p-3">
      <WaitingForPayload url={url} />
      <OrDivider />
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="w-full"
        disabled={!canSetSample}
        onClick={onWrite}>
        <ClipboardPasteIcon />
        {t("workspace.workflows.webhook_paste_example_payload")}
      </Button>
    </div>
  );
};

/** The expected payload's editor. A save clears the Test popover's browser copy, so Test run sends it. */
const usePayloadEditor = (workflowId: string) => {
  const { t } = useTranslation();
  const { setSample, resetSample } = useWorkflowWebhookMutations(workflowId);
  const [, setStoredTestPayload] = useStoredTestPayload(workflowId);
  // While Reset's DELETE runs, no save starts: it could land after the reset and bring the payload back.
  const isResettingRef = useRef(false);
  // Every save in flight, not just the latest: typing can start a second save before the first lands,
  // and Reset must wait for both (the mutation's own isPending only follows the latest).
  const [savesInFlight, setSavesInFlight] = useState(0);
  const latestSaveRef = useRef(0);
  const editor = useJsonSampleDraft((payload, { onSuccess }) => {
    if (isResettingRef.current) return;
    latestSaveRef.current += 1;
    const save = latestSaveRef.current;
    setSavesInFlight((count) => count + 1);
    void setSample
      .mutateAsync(payload)
      .then(
        () => {
          setStoredTestPayload(null);
          // Only the latest save says what's stored; an earlier one landing late doesn't.
          if (save === latestSaveRef.current) onSuccess();
        },
        (error: unknown) =>
          toast.error(getV3ApiErrorMessage(error, t("workspace.workflows.webhook_payload_save_failed")))
      )
      .finally(() => setSavesInFlight((count) => count - 1));
  });
  // A save scheduled after typing must not store the payload again once it is reset; Reset also waits
  // for a save already on its way (its buttons are disabled while one is). A failed reset keeps what was
  // typed and saves it after all.
  const reset = (onSuccess: () => void) => {
    isResettingRef.current = true;
    editor.cancelPendingSave();
    resetSample.mutate(undefined, {
      onSuccess: () => {
        isResettingRef.current = false;
        // Text typed while the DELETE ran scheduled a save of its own; the reset wins over it.
        editor.cancelPendingSave();
        setStoredTestPayload(null);
        editor.setDraft("");
        onSuccess();
      },
      onError: (error) => {
        isResettingRef.current = false;
        toast.error(getV3ApiErrorMessage(error, t("workspace.workflows.webhook_payload_reset_failed")));
        editor.resumePendingSave();
      },
    });
  };
  return { ...editor, isPending: savesInFlight > 0, reset, isResetting: resetSample.isPending };
};

type TEditor = ReturnType<typeof usePayloadEditor>;

/** The JSON editor for the expected payload, with the reason a pasted payload can't be used. */
const PayloadJsonEditor = ({
  editor,
  sample,
  canSetSample,
}: Readonly<{
  editor: TEditor;
  sample: TExpectedPayload | null;
  canSetSample: boolean;
}>) => {
  const { t } = useTranslation();
  const pasteErrorMessage = usePasteErrorMessage();
  const reason = editor.parsed && !editor.parsed.ok ? editor.parsed.reason : null;
  return (
    <div className="ph-no-capture">
      <JsonEditor
        id="workflow-webhook-payload"
        label={t("workspace.workflows.webhook_expected_payload")}
        value={editor.draft ?? (sample ? formatPayload(sample.payload) : "")}
        onChange={canSetSample ? editor.edit : undefined}
        allowEmpty
        placeholder='{ "customer": { "email": "jane@example.com" } }'
      />
      <p className="mt-1.5 text-xs text-slate-500">{t("workspace.workflows.webhook_payload_json_hint")}</p>
      {reason && reason !== "invalid_json" ? (
        <WorkflowFieldError id="workflow-webhook-payload-error">
          {pasteErrorMessage(reason)}
        </WorkflowFieldError>
      ) : null}
    </div>
  );
};

/** No expected payload and nothing received yet: write one, or send a test call. */
const NoPayloadCard = ({
  url,
  canSetSample,
  onWrite,
}: Readonly<{
  url: string;
  canSetSample: boolean;
  onWrite: () => void;
}>) => (
  <PayloadCard aside={<RequiredTag />}>
    <WaitingForCall url={url} canSetSample={canSetSample} onWrite={onWrite} />
  </PayloadCard>
);

/** No expected payload, but a call arrived: show what it sent, and let the editor choose to use it. */
const ReceivedCallCard = ({
  lastCall,
  editor,
  canSetSample,
}: Readonly<{
  lastCall: TLastCall;
  editor: TEditor;
  canSetSample: boolean;
}>) => {
  const { t } = useTranslation();
  const relativeTime = useRelativeTime();
  const callerIpLabel = useCallerIpLabel();
  const pasteErrorMessage = usePasteErrorMessage();
  const toggleId = useId();
  const [view, setView] = useState<TPayloadView>("variables");
  // The JSON tab edits a local copy of the call: kept across tab switches, shown as Variables when it
  // parses, and stored only by Confirm payload.
  const [text, setText] = useState(() => formatPayload(lastCall.payload));
  // Cleared text is no payload to confirm: Confirm would otherwise store the call it no longer shows.
  const isEmpty = text.trim() === "";
  const check = isEmpty ? null : parsePastedSample(text);
  const payload = check?.ok ? check.payload : lastCall.payload;
  const variables = check?.ok ? detectWebhookVariables(check.payload) : lastCall.variables;
  const reason = check && !check.ok ? check.reason : null;
  // An unknown caller (no IP, or one that can't be shown) is left out rather than written as "Unknown".
  const message =
    formatCallerIp(lastCall.callerIp).kind === "unknown"
      ? t("workspace.workflows.webhook_call_pending_no_ip", { time: relativeTime(lastCall.receivedAt) })
      : t("workspace.workflows.webhook_call_pending", {
          time: relativeTime(lastCall.receivedAt),
          ip: callerIpLabel(lastCall.callerIp),
        });
  return (
    <PayloadCard aside={null}>
      <div className="flex flex-col gap-3 border-t border-slate-100 p-3">
        {/* The waiting box's layout, now green with a check: the first example request arrived. */}
        <div className="flex flex-col items-center gap-3 rounded-lg bg-emerald-50 px-4 py-6 text-center">
          <CircleCheckIcon className="size-6 text-emerald-600" aria-hidden />
          <div>
            <p className="text-sm font-medium text-slate-800">
              {t("workspace.workflows.webhook_call_received_title")}
            </p>
            <p className="text-xs text-slate-500">{message}</p>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={!canSetSample || editor.isPending || reason !== null || isEmpty}
            loading={editor.isPending}
            onClick={() => editor.save(payload)}>
            {t("workspace.workflows.webhook_call_use")}
          </Button>
        </div>
        <span id={`${toggleId}-toggle-label`} className="sr-only">
          {t("workspace.workflows.webhook_payload_view")}
        </span>
        <TabToggle
          id={toggleId}
          value={view}
          onChange={setView}
          options={[
            { value: "variables", label: t("workspace.workflows.webhook_payload_view_variables") },
            { value: "json", label: t("workspace.workflows.webhook_payload_view_json") },
          ]}
        />
      </div>
      {view === "json" ? (
        <div className="ph-no-capture border-t border-slate-100 p-3">
          <JsonEditor
            id="workflow-webhook-received-payload"
            label={t("workspace.workflows.webhook_expected_payload")}
            value={text}
            onChange={canSetSample ? setText : undefined}
            allowEmpty
          />
          {reason && reason !== "invalid_json" ? (
            <WorkflowFieldError id="workflow-webhook-received-payload-error">
              {pasteErrorMessage(reason)}
            </WorkflowFieldError>
          ) : null}
        </div>
      ) : (
        <div className="border-t border-slate-100">
          <VariableRows variables={variables} />
        </div>
      )}
    </PayloadCard>
  );
};

/**
 * A newer call with different fields (review point 51): the received-call box's layout, in blue, with
 * the choice right there — Accept changes uses the call as the expected payload, Reject keeps the
 * current one. The field diff shows below it.
 */
const NewerCallBox = ({
  call,
  editor,
  canSetSample,
  onReject,
}: Readonly<{
  call: TLastCall;
  editor: TEditor;
  canSetSample: boolean;
  onReject: () => void;
}>) => {
  const { t } = useTranslation();
  const relativeTime = useRelativeTime();
  const timeIfToday = useTimeIfToday();
  // "Today at 9:56 PM …" reads better than the shared "Today, 9:56 PM" at the start of a sentence.
  const todayTime = timeIfToday(call.receivedAt);
  const description = todayTime
    ? t("workspace.workflows.webhook_call_newer_today", { time: todayTime })
    : t("workspace.workflows.webhook_call_newer", { time: relativeTime(call.receivedAt) });
  return (
    <div className="border-t border-slate-100 p-3">
      <div className="flex flex-col items-center gap-3 rounded-lg bg-blue-50 px-4 py-6 text-center">
        <TriangleAlertIcon className="size-6 text-blue-600" aria-hidden />
        <div>
          <p className="text-sm font-medium text-slate-800">
            {t("workspace.workflows.webhook_call_newer_title")}
          </p>
          <p className="text-xs text-slate-500">{description}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={!canSetSample || editor.isPending}
            loading={editor.isPending}
            onClick={() => editor.save(call.payload)}>
            {t("workspace.workflows.webhook_call_accept")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="bg-white"
            disabled={!canSetSample}
            onClick={onReject}>
            {t("workspace.workflows.webhook_call_reject")}
          </Button>
        </div>
      </div>
    </div>
  );
};

/** The fields of a newer call against the expected payload: unchanged as usual, removed struck through, new in bold. */
const VariableDiffRows = ({
  current,
  next,
}: Readonly<{ current: TExpectedPayload["variables"]; next: TExpectedPayload["variables"] }>) => {
  const { t } = useTranslation();
  const typeLabel = useTypeLabel();
  const rows = diffVariableListRows(current, next);
  return (
    <ul className="flex flex-col divide-y divide-slate-100">
      {rows.map((row) => (
        <li
          key={`${row.change}-${row.path}`}
          className={cn(
            "flex items-center justify-between gap-2 px-3 py-1.5 text-xs",
            row.change === "removed" ? "text-slate-400" : "text-slate-800"
          )}>
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "truncate font-mono",
                row.change === "removed" && "line-through",
                row.change === "added" && "font-semibold"
              )}>
              {row.name}
            </span>
            {row.change === "removed" ? (
              <Badge text={t("workspace.workflows.webhook_field_removed")} type="error" size="tiny" />
            ) : null}
            {row.change === "added" ? (
              <Badge text={t("workspace.workflows.webhook_field_new")} type="success" size="tiny" />
            ) : null}
          </span>
          <span className="shrink-0 rounded-full border border-slate-200 px-1.5 py-0.5 text-slate-600">
            {typeLabel(row.typeLabel)}
          </span>
        </li>
      ))}
    </ul>
  );
};

/**
 * The set payload's actions, right-aligned in its header and read from the right: Edit (the JSON editor;
 * again for the Variables), when it was saved (information only) and Reset payload (back to waiting for
 * a first call).
 */
const PayloadActions = ({
  sample,
  editor,
  view,
  onViewChange,
  canSetSample,
  onReset,
}: Readonly<{
  sample: TExpectedPayload;
  editor: TEditor;
  view: TPayloadView;
  onViewChange: (next: TPayloadView) => void;
  canSetSample: boolean;
  onReset: () => void;
}>) => {
  const { t } = useTranslation();
  const relativeTime = useRelativeTime();
  const timeIfToday = useTimeIfToday();
  // "today at 8:01 PM" reads better than the shared "Today, 8:01 PM" in a sentence.
  const savedLabel = (() => {
    if (editor.hasUnsavedEdit) return t("workspace.workflows.webhook_payload_saving");
    const todayTime = timeIfToday(sample.updatedAt);
    if (todayTime) return t("workspace.workflows.webhook_payload_last_saved_today", { time: todayTime });
    return t("workspace.workflows.webhook_expected_payload_owned", { time: relativeTime(sample.updatedAt) });
  })();
  const isEditing = view === "json";
  const [isResetConfirmOpen, setIsResetConfirmOpen] = useState(false);
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <InfoTooltipRenderer tooltipContent={t("workspace.workflows.webhook_payload_reset")}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-slate-500"
          disabled={!canSetSample || editor.isResetting || editor.isPending}
          aria-label={t("workspace.workflows.webhook_payload_reset")}
          onClick={() => setIsResetConfirmOpen(true)}>
          <RotateCcwIcon />
        </Button>
      </InfoTooltipRenderer>
      {/* Not a control: when it was saved, in the tooltip and, for screen readers, as text. */}
      <InfoTooltipRenderer tooltipContent={savedLabel}>
        <span className="flex size-7 items-center justify-center text-slate-400">
          <SaveIcon className="size-4" aria-hidden />
          <span className="sr-only">{savedLabel}</span>
        </span>
      </InfoTooltipRenderer>
      <InfoTooltipRenderer tooltipContent={t("common.edit")}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className={cn("text-slate-500", isEditing && "bg-slate-100 text-slate-900")}
          aria-label={t("common.edit")}
          aria-pressed={isEditing}
          onClick={() => onViewChange(isEditing ? "variables" : "json")}>
          <PencilIcon />
        </Button>
      </InfoTooltipRenderer>
      {/* Reset deletes the payload enabling needs and the last call, so it asks first, as Regenerate does. */}
      <ConfirmationModal
        open={isResetConfirmOpen}
        setOpen={setIsResetConfirmOpen}
        title={t("workspace.workflows.webhook_payload_reset_title")}
        body={t("workspace.workflows.webhook_payload_reset_body")}
        buttonText={t("workspace.workflows.webhook_payload_reset")}
        buttonVariant="destructive"
        buttonLoading={editor.isResetting}
        isButtonDisabled={editor.isPending}
        onConfirm={() => {
          setIsResetConfirmOpen(false);
          onReset();
        }}
      />
    </div>
  );
};

/**
 * The expected payload being written, or set. One card for both, so the JSON editor stays mounted, with
 * its focus and cursor, when the first save sets the payload. A newer call with different fields is
 * offered, never applied on its own.
 */
const ExpectedPayloadCard = ({
  sample,
  lastCall,
  editor,
  canSetSample,
  testCallUrl,
  onReset,
}: Readonly<{
  sample: TExpectedPayload | null;
  lastCall: TLastCall | null;
  editor: TEditor;
  canSetSample: boolean;
  /** While the first payload is being pasted: keep waiting for an example request above the editor. */
  testCallUrl?: string;
  /** After Reset payload: back to waiting for a first call. */
  onReset: () => void;
}>) => {
  // Opened to write the first payload: the JSON view, so the editor is still there once it saves.
  const [view, setView] = useState<TPayloadView>(sample ? "variables" : "json");
  const [dismissedCallAt, setDismissedCallAt] = useState<string | null>(null);
  const newerCall = sample && isNewerDifferentCall(lastCall, sample, dismissedCallAt) ? lastCall : null;

  // With no payload yet, or in Edit, the JSON editor; else a newer call's field diff; else the Variables.
  let body: ReactNode;
  if (!sample || view === "json") {
    body = (
      <div className="p-3">
        <PayloadJsonEditor editor={editor} sample={sample} canSetSample={canSetSample} />
      </div>
    );
  } else if (newerCall) {
    body = <VariableDiffRows current={sample.variables} next={newerCall.variables} />;
  } else {
    body = (
      <ExpectedPayloadBody
        // What was typed in Edit, not stored yet, already shows as Variables.
        variables={editor.parsed?.ok ? detectWebhookVariables(editor.parsed.payload) : sample.variables}
      />
    );
  }

  return (
    <PayloadCard
      aside={
        sample ? (
          <PayloadActions
            sample={sample}
            editor={editor}
            view={view}
            onViewChange={setView}
            canSetSample={canSetSample}
            onReset={() => editor.reset(onReset)}
          />
        ) : (
          <RequiredTag />
        )
      }>
      {newerCall ? (
        <NewerCallBox
          call={newerCall}
          editor={editor}
          canSetSample={canSetSample}
          onReject={() => setDismissedCallAt(newerCall.receivedAt)}
        />
      ) : null}
      {testCallUrl && !newerCall ? (
        <div className="flex flex-col gap-3 border-t border-slate-100 p-3">
          <WaitingForPayload url={testCallUrl} />
          <OrDivider />
        </div>
      ) : null}
      <div className="border-t border-slate-100">{body}</div>
    </PayloadCard>
  );
};

/**
 * The Webhook trigger's expected payload (ADR 0052): what the calling system sends to the Secret URL.
 * Editors own it: they confirm a received example request, or paste one. Calls never
 * change it, so the Variables the steps use and the payload Test run sends stay put. Enabling the
 * workflow requires it.
 */
export const WebhookPayloadSection = ({
  workflowId,
  url,
  sample,
  lastCall,
  canSetSample,
}: Readonly<{
  readonly workflowId: string;
  readonly url: string;
  readonly sample: TExpectedPayload | null;
  readonly lastCall: TLastCall | null;
  readonly canSetSample: boolean;
}>) => {
  const editor = usePayloadEditor(workflowId);
  const [isWriting, setIsWriting] = useState(false);
  const startWriting = () => {
    setIsWriting(true);
    editor.setDraft("");
  };

  // Stays on the same card when the first save sets the payload, so typing carries on uninterrupted.
  if (sample || isWriting) {
    return (
      <ExpectedPayloadCard
        sample={sample}
        lastCall={lastCall}
        editor={editor}
        canSetSample={canSetSample}
        testCallUrl={isWriting && !lastCall ? url : undefined}
        onReset={() => setIsWriting(false)}
      />
    );
  }
  if (lastCall) {
    // Keyed by the call: a newer one starts a fresh copy, so Confirm saves the call the box shows.
    return (
      <ReceivedCallCard
        key={lastCall.receivedAt}
        lastCall={lastCall}
        editor={editor}
        canSetSample={canSetSample}
      />
    );
  }
  return <NoPayloadCard url={url} canSetSample={canSetSample} onWrite={startWriting} />;
};

/** The set expected payload when the editor isn't shown: the call under review, or the Variables. */
const ExpectedPayloadBody = ({ variables }: Readonly<{ variables: TExpectedPayload["variables"] }>) => {
  const { t } = useTranslation();
  return (
    <>
      <VariableRows variables={variables} />
      <p className="border-t border-slate-100 px-3 py-2 text-xs text-slate-500">
        {t("workspace.workflows.webhook_sample_variables_help")}
      </p>
    </>
  );
};
