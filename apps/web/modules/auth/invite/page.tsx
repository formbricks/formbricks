import Link from "next/link";
import { logger } from "@formbricks/logger";
import { WEBAPP_URL } from "@/lib/constants";
import { NEXT_BASE_PATH } from "@/lib/env-client";
import { verifyInviteToken } from "@/lib/jwt";
import { getUser } from "@/lib/user/service";
import { loggableError } from "@/lib/utils/loggable-error";
import { getTranslate } from "@/lingodotdev/server";
import { FormWrapper } from "@/modules/auth/components/form-wrapper";
import { getInvite } from "@/modules/auth/invite/lib/invite";
import { getSession } from "@/modules/auth/lib/session";
import { Button } from "@/modules/ui/components/button";
import { AcceptInvitation } from "./components/accept-invitation";
import { ContentLayout } from "./components/content-layout";

interface InvitePageProps {
  searchParams: Promise<{ token: string }>;
}

const getInviteScreen = async (searchParams: Awaited<InvitePageProps["searchParams"]>) => {
  const t = await getTranslate();
  const session = await getSession();
  const user = session?.user.id ? await getUser(session.user.id) : null;

  try {
    const { inviteId, email } = verifyInviteToken(searchParams.token);

    const invite = await getInvite(inviteId);

    if (!invite) {
      return (
        <ContentLayout
          headline={t("auth.invite.invite_not_found")}
          description={t("auth.invite.invite_not_found_description")}
        />
      );
    }

    const isInviteExpired = new Date(invite.expiresAt) < new Date();

    if (isInviteExpired) {
      return (
        <ContentLayout
          headline={t("auth.invite.invite_expired")}
          description={t("auth.invite.invite_expired_description")}
        />
      );
    }

    if (!session) {
      const redirectUrl = WEBAPP_URL + "/invite?token=" + searchParams.token;
      const encodedEmail = encodeURIComponent(email);
      return (
        <ContentLayout
          headline={t("auth.invite.you_are_invited")}
          description={t("auth.invite.sign_in_to_accept_description")}>
          <Button className="h-11 w-full justify-center sm:h-9" asChild>
            <Link href={`/auth/signup?inviteToken=${searchParams.token}&email=${encodedEmail}`}>
              {t("auth.invite.create_account")}
            </Link>
          </Button>
          {/* Not a <Link>: someone signed in by now is sent on into the app, which would keep this page's
              signed-out policy and block the images of survey content. */}
          <Button variant="secondary" className="h-11 w-full justify-center sm:h-9" asChild>
            <a href={`${NEXT_BASE_PATH}/auth/login?callbackUrl=${redirectUrl}&email=${encodedEmail}`}>
              {t("auth.invite.login")}
            </a>
          </Button>
        </ContentLayout>
      );
    }

    if (user?.email?.toLowerCase() !== email?.toLowerCase()) {
      return (
        <ContentLayout
          headline={t("auth.invite.email_does_not_match")}
          description={t("auth.invite.email_does_not_match_description")}>
          <Button className="h-11 w-full justify-center sm:h-9" asChild>
            <Link href="/">{t("auth.invite.go_to_app")}</Link>
          </Button>
        </ContentLayout>
      );
    }

    // Nothing is joined on a GET: the user accepts explicitly, and the route checks everything again.
    return <AcceptInvitation token={searchParams.token} />;
  } catch (e) {
    logger.error({ err: loggableError(e) }, "Error in InvitePage");
    return (
      <ContentLayout
        headline={t("auth.invite.invite_not_found")}
        description={t("auth.invite.invite_not_found_description")}
      />
    );
  }
};

export const InvitePage = async (props: Readonly<InvitePageProps>) => (
  <FormWrapper>{await getInviteScreen(await props.searchParams)}</FormWrapper>
);
