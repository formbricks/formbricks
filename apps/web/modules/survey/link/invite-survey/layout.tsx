import { notFound } from "next/navigation";
import { LinkSurveyLayout } from "@/modules/survey/link/layout";
import { getSurveyInvitePageLink } from "@/modules/survey/link/lib/invite-link";

/**
 * The `/i/<token>` layout: the link survey layout, and row 2 of "What a link shows" (spec 5.1). A draft,
 * archived or app survey is a 404 thrown here, so the parent segment's not-found renders, the page `/s/`
 * shows for such a survey. The page's own not-found is the invite's "link invalid" screen (row 1), which a
 * single segment's not-found could not tell apart from this one.
 */
export const InviteSurveyLayout = async ({
  children,
  params,
}: {
  readonly children: React.ReactNode;
  readonly params: Promise<{ token: string }>;
}) => {
  const { token } = await params;
  const { access } = await getSurveyInvitePageLink(token);
  if (access.decision === "survey_unavailable") notFound();

  return <LinkSurveyLayout>{children}</LinkSurveyLayout>;
};
