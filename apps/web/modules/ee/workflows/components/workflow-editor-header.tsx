"use client";

import { ArrowLeftIcon, CircleHelpIcon, WorkflowIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { WorkflowHeaderCta } from "@/modules/ee/workflows/components/workflow-header-cta";
import { WorkflowPageTitle } from "@/modules/ee/workflows/components/workflow-page-title";
import { WorkflowTestPopover } from "@/modules/ee/workflows/components/workflow-test-popover";
import { useWorkflowTestRun } from "@/modules/ee/workflows/hooks/use-workflow-test-run";
import { WORKFLOWS_DOCS_URL } from "@/modules/ee/workflows/lib/docs";
import { Button } from "@/modules/ui/components/button";
import { InfoTooltipRenderer } from "@/modules/ui/components/info-tooltip";

/** One docs link for the whole editor, instead of a link per step that goes stale. */
const WorkflowDocsButton = () => {
  const { t } = useTranslation();
  return (
    <InfoTooltipRenderer tooltipContent={t("workspace.workflows.open_docs")}>
      <Button variant="ghost" size="icon" className="size-8 text-slate-600" asChild>
        <a
          href={WORKFLOWS_DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("workspace.workflows.open_docs")}>
          <CircleHelpIcon />
        </a>
      </Button>
    </InfoTooltipRenderer>
  );
};

const HeaderBar = ({
  workspaceId,
  title,
  actions,
}: {
  readonly workspaceId: string;
  readonly title: ReactNode;
  readonly actions?: ReactNode;
}) => {
  const { t } = useTranslation();
  return (
    // Copies the Creatives editor bar (creative-editor.tsx): ghost back button, the name edited in
    // place, then the controls pushed to the right.
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4">
      <Button variant="ghost" size="icon" className="size-8 shrink-0 text-slate-600" asChild>
        <Link href={`/workspaces/${workspaceId}/workflows`} aria-label={t("common.back")}>
          <ArrowLeftIcon />
        </Link>
      </Button>
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-600">
          <WorkflowIcon className="size-4" aria-hidden="true" />
        </span>
        {title}
      </div>
      {actions ? <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
};

interface WorkflowEditorHeaderProps {
  workspaceId: string;
  workflowId: string;
  isReadOnly: boolean;
}

/** The header of a workflow: back to the list, name in place, status pill, auto-save, Test run, status menu. */
export const WorkflowEditorHeader = ({
  workspaceId,
  workflowId,
  isReadOnly,
}: Readonly<WorkflowEditorHeaderProps>) => {
  // The server layout can't pass a function, so the Test run is wired here, on the client: the
  // header's Test opens the test form in a popover, where "Run test" starts it (review point 3).
  const testRun = useWorkflowTestRun({ workspaceId, workflowId, isReadOnly });

  return (
    <HeaderBar
      workspaceId={workspaceId}
      title={<WorkflowPageTitle workflowId={workflowId} isReadOnly={isReadOnly} />}
      actions={
        <>
          <WorkflowDocsButton />
          <WorkflowHeaderCta
            workflowId={workflowId}
            isReadOnly={isReadOnly}
            testControl={
              <WorkflowTestPopover workflowId={workflowId} isReadOnly={isReadOnly} testRun={testRun} />
            }
          />
        </>
      }
    />
  );
};

/** The same bar with a fixed title, for an organization without Workflows. */
export const WorkflowEditorPlainHeader = ({
  workspaceId,
  title,
}: Readonly<{ workspaceId: string; title: string }>) => (
  <HeaderBar
    workspaceId={workspaceId}
    title={<span className="truncate text-base font-semibold text-slate-900">{title}</span>}
  />
);
