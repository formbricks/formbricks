"use client";

import { ArrowUpRightIcon, LockIcon } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { useCreativesAccess } from "@/modules/ee/creatives/components/creatives-access-provider";
import { hasCreatives } from "@/modules/ee/creatives/lib/access-rules";
import { VisibilityBlockersAlert } from "@/modules/survey/visibility/components/visibility-blockers-alert";
import { useRestrictedAudience } from "@/modules/survey/visibility/hooks/use-restricted-audience";
import { type TRestrictedAuthor, groupBlockersByType } from "@/modules/survey/visibility/lib/collaborate";
import { getCollaboratorNames } from "@/modules/survey/visibility/lib/collaborators";
import { SURVEY_VISIBILITY_DOCS_URL } from "@/modules/survey/visibility/lib/constants";
import type { TSurveyCollaborator, TSurveyVisibilityBlocker } from "@/modules/survey/visibility/types";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";

interface RestrictConfirmationDialogProps {
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  author: TRestrictedAuthor;
  /** Who keeps access by name or team once the survey is restricted, unsaved changes included. */
  collaborators: readonly TSurveyCollaborator[];
  /** The list has unsaved changes. `impact` counts with the stored one, so no number is given then. */
  hasNewCollaborators: boolean;
  /** Who loses access; `null` while the visibility sub-resource is still loading. */
  impact: Readonly<{ memberCount: number; responseCount: number }> | null;
  blockers: readonly TSurveyVisibilityBlocker[];
  onConfirm: () => void;
  isSubmitting?: boolean;
}

/**
 * Visible → Restricted always passes through here. It spells out who loses access, compares what the
 * survey can do before and after, and refuses to continue while connections still depend on it.
 */
export const RestrictConfirmationDialog = ({
  open,
  setOpen,
  author,
  collaborators,
  hasNewCollaborators,
  impact,
  blockers,
  onConfirm,
  isSubmitting = false,
}: Readonly<RestrictConfirmationDialogProps>) => {
  const { t } = useTranslation();
  const restrictedAudience = useRestrictedAudience(author, getCollaboratorNames(collaborators));
  const blockerGroups = groupBlockersByType(blockers);
  const yes = t("common.yes");
  const no = t("common.no");
  const showsCreatives = hasCreatives(useCreativesAccess());

  const rows = [
    {
      label: t("workspace.surveys.visibility.who_can_access"),
      before: t("workspace.surveys.visibility.everyone_in_workspace_and_owners_managers"),
      after: restrictedAudience,
    },
    { label: t("workspace.surveys.visibility.can_collect_responses"), before: yes, after: yes },
    { label: t("workspace.surveys.visibility.feedback_sources"), before: yes, after: no },
    { label: t("common.integrations"), before: yes, after: no },
    { label: t("common.webhooks"), before: yes, after: no },
    { label: t("common.workflows"), before: yes, after: no },
    // A creative can't open a Restricted survey (ENG-3868). Left out where Creatives doesn't exist
    // for the workspace (ENG-6602).
    ...(showsCreatives ? [{ label: t("common.creatives"), before: yes, after: no }] : []),
  ];

  const describeImpact = ({ memberCount, responseCount }: NonNullable<typeof impact>) =>
    hasNewCollaborators
      ? t("workspace.surveys.visibility.restrict_dialog_impact_collaborators", { responseCount })
      : t("workspace.surveys.visibility.restrict_dialog_impact", { memberCount, responseCount });

  return (
    <ConfirmationModal
      open={open}
      setOpen={setOpen}
      Icon={LockIcon}
      title={t("workspace.surveys.visibility.restrict_dialog_title")}
      description={impact ? describeImpact(impact) : ""}
      body={
        <div className="space-y-4 whitespace-normal">
          <table className="w-full table-fixed text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th scope="col" className="w-1/3 py-2 pr-2 font-normal">
                  <span className="sr-only">{t("common.visibility")}</span>
                </th>
                <th scope="col" className="py-2 pr-2 font-medium text-slate-800">
                  {t("workspace.surveys.visibility.visible_to_workspace")}
                </th>
                <th scope="col" className="py-2 font-medium text-slate-800">
                  {t("workspace.surveys.visibility.restricted")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label} className="border-b border-slate-100 align-top last:border-b-0">
                  <th scope="row" className="py-2 pr-2 font-normal text-slate-500">
                    {row.label}
                  </th>
                  <td className="py-2 pr-2 text-slate-800">{row.before}</td>
                  <td className="py-2 text-slate-800">{row.after}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <VisibilityBlockersAlert blockers={blockers} />

          <a
            href={SURVEY_VISIBILITY_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sm text-slate-500 underline-offset-4 hover:text-slate-800 hover:underline">
            {t("common.learn_more")}
            <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
          </a>
        </div>
      }
      buttonText={t("workspace.surveys.visibility.change_to_restricted")}
      isButtonDisabled={blockerGroups.length > 0 || impact === null}
      buttonLoading={isSubmitting}
      cancelButtonText={t("workspace.surveys.visibility.keep_visible_to_workspace")}
      onConfirm={onConfirm}
    />
  );
};
