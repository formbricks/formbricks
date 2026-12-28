"use client";

import { useTranslation } from "react-i18next";
import type { TRestrictedAuthor } from "@/modules/survey/visibility/lib/collaborate";
import type { TCollaboratorNames } from "@/modules/survey/visibility/lib/collaborators";

/**
 * Everyone who can see a restricted survey, in one line: the author by their role on the survey, the first
 * collaborators by name, a count of the others, and the organization's owners and managers.
 */
export const useRestrictedAudience = (
  author: TRestrictedAuthor,
  collaborators: TCollaboratorNames | null
): string => {
  const { t, i18n } = useTranslation();

  if (!collaborators || collaborators.total === 0) {
    switch (author.kind) {
      case "you":
        return t("workspace.surveys.visibility.you_and_owners_managers");
      case "named":
        return t("workspace.surveys.visibility.author_and_owners_managers", { author: author.name });
      default:
        return t("workspace.surveys.visibility.owners_managers");
    }
  }

  const names = new Intl.ListFormat(i18n.resolvedLanguage ?? "en-US", { type: "unit" }).format(
    collaborators.names
  );
  const more = collaborators.total - collaborators.names.length;
  if (more > 0) {
    switch (author.kind) {
      case "you":
        return t("workspace.surveys.visibility.you_and_more_collaborators", { names, more });
      case "named":
        return t("workspace.surveys.visibility.author_and_more_collaborators", {
          author: author.name,
          names,
          more,
        });
      default:
        return t("workspace.surveys.visibility.more_collaborators", { names, more });
    }
  }
  switch (author.kind) {
    case "you":
      return t("workspace.surveys.visibility.you_and_collaborators", { names });
    case "named":
      return t("workspace.surveys.visibility.author_and_collaborators", { author: author.name, names });
    default:
      return t("workspace.surveys.visibility.collaborators", { names });
  }
};
