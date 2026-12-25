import type { Prisma } from "@formbricks/database/prisma";
import { AuthenticationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TTag } from "@formbricks/types/tags";
import { DEFAULT_LOCALE } from "@/lib/constants";
import { getUser } from "@/lib/user/service";
import { getWorkspace } from "@/lib/workspace/service";
import { getTranslate } from "@/lingodotdev/server";
import { getSession } from "@/modules/auth/lib/session";
import { getContactActivityPage } from "../lib/activity-page";
import { ActivityTimeline } from "./activity-timeline";

interface ActivitySectionProps {
  workspaceId: string;
  contactId: string;
  environmentTags: TTag[];
  isReadOnly: boolean;
  visibleSurveyWhere: Prisma.SurveyWhereInput;
  writableSurveyWhere: Prisma.SurveyWhereInput;
}

export const ActivitySection = async ({
  workspaceId,
  contactId,
  environmentTags,
  isReadOnly,
  visibleSurveyWhere,
  writableSurveyWhere,
}: Readonly<ActivitySectionProps>) => {
  // ENG-7962: the newest page only; the timeline's "Load more" reads the next ones.
  const [initialPage, workspace] = await Promise.all([
    getContactActivityPage({
      contactId,
      workspaceId,
      visibleSurveyWhere,
      writableSurveyWhere,
      order: "desc",
      after: null,
    }),
    getWorkspace(workspaceId),
  ]);

  if (!workspace) {
    throw new ResourceNotFoundError("Workspace", null);
  }

  const session = await getSession();
  const t = await getTranslate();

  if (!session) {
    throw new AuthenticationError(t("common.not_authenticated"));
  }

  const user = await getUser(session.user.id);
  if (!user) {
    throw new AuthenticationError(t("common.not_authenticated"));
  }

  const locale = user.locale ?? DEFAULT_LOCALE;

  return (
    <ActivityTimeline
      user={user}
      initialPage={initialPage}
      contactId={contactId}
      workspaceId={workspaceId}
      environmentTags={environmentTags}
      locale={locale}
      isReadOnly={isReadOnly}
    />
  );
};
