"use client";

import { type CSSProperties, type RefObject, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type TWorkflowSendEmailActionNode, isVariableEmailRecipient } from "@formbricks/workflows";
import { WorkflowEmailPreviewButton } from "@/modules/ee/workflows/components/inspector/workflow-email-preview-dialog";
import {
  WorkflowFieldError,
  WorkflowFieldLabel,
} from "@/modules/ee/workflows/components/inspector/workflow-field";
import { getWorkflowVariableOptionIcon } from "@/modules/ee/workflows/components/variable-picker/response-option-display";
import { toEmailBodyEditorHtml } from "@/modules/ee/workflows/lib/email-body-editor-html";
import type { getSendEmailButtonColorVars } from "@/modules/ee/workflows/lib/email-brand-kit";
import {
  type TWorkflowVariableGroup,
  type getSendEmailBodyRecall,
  getWorkflowInviteLinkTargets,
} from "@/modules/ee/workflows/lib/variable-picker";
import { Editor } from "@/modules/ui/components/editor";
import type { TEditorRecallSource } from "@/modules/ui/components/editor/components/recall-source";

type TSendEmailBodyRecall = ReturnType<typeof getSendEmailBodyRecall>;

/** The line under the body that says what @ inserts, when it inserts Variables (ADR 0082). */
const EmailBodyHelp = ({ bodyRecall }: { readonly bodyRecall: TSendEmailBodyRecall }) => {
  const { t } = useTranslation();
  if (bodyRecall === "inviteLinks") {
    return <p className="text-xs text-slate-500">{t("workspace.workflows.email_body_help_invite_links")}</p>;
  }
  if (bodyRecall === "variables") {
    return <p className="text-xs text-slate-500">{t("workspace.workflows.email_body_help_variables")}</p>;
  }
  return null;
};

interface WorkflowEmailBodyFieldProps {
  node: TWorkflowSendEmailActionNode;
  isEditable: boolean;
  /** What @ inserts in the body (`getSendEmailBodyRecall`). */
  bodyRecall: TSendEmailBodyRecall;
  /** What @ opens; none when the body takes no recall. */
  recallSource: TEditorRecallSource | undefined;
  /** The Variables at this step, for the link button's Create invite links. */
  variableGroups: readonly TWorkflowVariableGroup[];
  /** The body's required error, once the field may show it. */
  error: string | null;
  /** Called with each body the editor reports that differs from the one it shows. */
  onChange: (body: string) => void;
  onEmptyChange: (isEmpty: boolean) => void;
  /** The field's wrapper, where the problems dialog's jump finds the editor's contenteditable. */
  wrapperRef: RefObject<HTMLDivElement | null>;
  /** The step kit's Brand and Brand text for button links (`getSendEmailButtonColorVars`). */
  buttonColorVars: ReturnType<typeof getSendEmailButtonColorVars>;
  /** The workflow's id, for the Preview; none until the editor has loaded the workflow. */
  workflowId: string | undefined;
  /**
   * Whether the viewer may call the Preview, which needs edit rights on the workspace (the member's
   * server-resolved access, not the step's `isEditable`: an enabled or archived workflow still previews).
   */
  canPreview: boolean;
  /** Who the Preview shows the email going to (`getPreviewRecipient`). */
  previewRecipient: string;
}

/**
 * A Send email step's body: the recall Editor with its links and buttons, its error and help, and the
 * Preview of the unsaved subject and body (ENG-7915). It re-seeds the editor when the body changes outside
 * it (Undo, Redo, a cleared survey).
 */
export const WorkflowEmailBodyField = ({
  node,
  isEditable,
  bodyRecall,
  recallSource,
  variableGroups,
  error,
  onChange,
  onEmptyChange,
  wrapperRef,
  buttonColorVars,
  workflowId,
  canPreview,
  previewRecipient,
}: Readonly<WorkflowEmailBodyFieldProps>) => {
  const { t } = useTranslation();
  const [firstRender, setFirstRender] = useState(true);
  // Bumped to re-seed the body editor when the body changes outside it.
  const [bodyEditorKey, setBodyEditorKey] = useState(0);
  // The body the editor shows. One that differs came from outside it (Undo, Redo), and the editor
  // only reads its text when seeded, so it is re-seeded to show it.
  const [editorBody, setEditorBody] = useState(node.config.body);
  if (node.config.body !== editorBody) {
    setEditorBody(node.config.body);
    setFirstRender(true);
    setBodyEditorKey((key) => key + 1);
  }

  // The editor reports its text on every update: typing, but also its seed and a selection change.
  // What it reports is already on screen, so it never re-seeds the editor.
  const updateBody = (nextBody: string) => {
    // A read-only step keeps its body. Taking the editor's spelling of it as shown would re-seed the
    // editor on the next render, which reports again, without end.
    if (!isEditable) return;
    setEditorBody(nextBody);
    onChange(nextBody);
  };

  const isVariableRecipient = isVariableEmailRecipient(node.config.to);
  // The body's link button: each earlier Create invite step's link, behind a text the author types, and
  // the response's link in the app unless the email is fixed. A typed web address is offered either way
  // (`isExternalUrlsAllowed` below, ADR 0082).
  const linkTargets = useMemo(
    () => ({
      // Each with the icon the @ picker shows it with.
      options: getWorkflowInviteLinkTargets(variableGroups, t, {
        withResponseLink: !isVariableRecipient,
      }).map(({ groupKind, iconKey, ...option }) => ({
        ...option,
        icon: getWorkflowVariableOptionIcon({ kind: groupKind }, { iconKey }),
      })),
      emptyHint: t("workspace.workflows.email_link_no_invite"),
    }),
    [variableGroups, t, isVariableRecipient]
  );

  return (
    // The editor defaults to a 2-line min-height (48px); a 4-line body (24px line-height) better matches
    // the amount of content an email body usually holds.
    <div
      className="flex flex-col gap-2 [--editor-min-height:96px]"
      ref={wrapperRef}
      style={buttonColorVars as CSSProperties | undefined}>
      <WorkflowFieldLabel id="workflow-email-body-label" isRequired isInvalid={error !== null}>
        {t("workspace.workflows.email_body_label")}
      </WorkflowFieldLabel>
      <Editor
        key={bodyEditorKey}
        // The editor's contenteditable takes its accessible name from this label.
        id="workflow-email-body-label"
        disableLists
        // No @ button when the body takes no recall (a Variable recipient: the email must be fixed).
        excludedToolbarItems={recallSource ? ["blockType"] : ["blockType", "recall"]}
        getText={() => toEmailBodyEditorHtml(node.config.body)}
        setText={updateBody}
        // The editor is the authority on its own emptiness: its serialized value keeps the
        // enclosing `<p>` even when blank, so "had content at some point" is the only reliable
        // signal that the user has engaged with this field.
        onEmptyChange={onEmptyChange}
        isInvalid={error !== null}
        ariaDescribedBy={error ? "workflow-email-body-error" : undefined}
        firstRender={firstRender}
        setFirstRender={setFirstRender}
        editable={isEditable}
        placeholder={t("workspace.workflows.email_body_placeholder")}
        recallSource={recallSource}
        // A web address the author types is fixed text, so a fixed email may link to it too (ADR 0082).
        isExternalUrlsAllowed
        linkTargets={linkTargets}
        // A link can be sent as a button in the step kit's colors (ENG-7920).
        allowLinkButtons
      />
      {error ? <WorkflowFieldError id="workflow-email-body-error">{error}</WorkflowFieldError> : null}
      <EmailBodyHelp bodyRecall={bodyRecall} />
      {/* The unsaved subject and body in the step's kit, with placeholders (ENG-7915). The wrapper keeps
          the button its own width in the column. */}
      {workflowId === undefined || !canPreview ? null : (
        <div>
          <WorkflowEmailPreviewButton
            workflowId={workflowId}
            to={previewRecipient}
            config={node.config}
            recallSource={recallSource}
          />
        </div>
      )}
    </div>
  );
};
