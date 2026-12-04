"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Workspace } from "@formbricks/database/prisma-browser";
import type { TSurveyStyling } from "@formbricks/types/surveys/types";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TSurveyInviteOpenResource } from "@/app/api/internal/survey-invite-opens/serializers";
import { SurveyClientWrapper } from "@/modules/survey/link/components/survey-client-wrapper";
import { openSurveyInvite } from "@/modules/survey/link/lib/api-client";
import { getSurveyInviteHiddenFields } from "@/modules/survey/link/lib/hidden-fields";

interface InviteSurveyProps {
  /** The token of the page's invite link. */
  inviteToken: string;
  workspace: Pick<Workspace, "styling" | "logo" | "linkSurveyBranding" | "customHeadScripts">;
  styling: TWorkspaceStyling | TSurveyStyling;
  publicDomain: string;
  languageCode: string;
  isEmbed: boolean;
  isPreview: boolean;
  recaptchaSiteKey?: string;
  isSpamProtectionEnabled: boolean;
  responseCount?: number;
  creativeId?: string;
  IMPRINT_URL?: string;
  PRIVACY_URL?: string;
  TERMS_URL?: string;
  IS_FORMBRICKS_CLOUD: boolean;
  /** The app's release version, which the survey renderer is loaded under. */
  rendererVersion?: string;
}

/**
 * The live invite of an `/i/` page (ADR 0070). The page itself carries no survey and no Embedded Data, so a
 * mail scanner or a link preview that fetches it opens nothing. This makes the one call that opens the
 * invite and returns its survey, as the PIN screen gets its survey from the PIN check, then renders it like
 * every survey link, with the token on every save. An unfinished invite is continued from the earlier
 * answers the call returns, in any browser: the link alone is enough, and nothing is kept in the browser
 * (ADR 0090). When the link stopped being answerable since the page
 * loaded, the call answers 404 and the page re-renders the screen a fresh load shows.
 */
export const InviteSurvey = ({ inviteToken, ...props }: Readonly<InviteSurveyProps>) => {
  const router = useRouter();
  const [opened, setOpened] = useState<TSurveyInviteOpenResource>();
  // One open per page: a re-run of the effect (StrictMode) would only repeat a call that changes nothing.
  const requested = useRef(false);

  useEffect(() => {
    if (requested.current) return;
    requested.current = true;
    // A refusal (or a failed call) re-renders the page, which shows what a fresh load would: the screen of a
    // link that can't be answered right now.
    openSurveyInvite({ token: inviteToken })
      .then(setOpened)
      .catch(() => router.refresh());
  }, [inviteToken, router]);

  if (!opened) return null;

  return (
    <SurveyClientWrapper
      {...props}
      survey={opened.survey}
      customCss={opened.customCss}
      inviteToken={inviteToken}
      inviteEmbeddedData={getSurveyInviteHiddenFields(opened.embeddedData)}
      continuedResponse={opened.continuedResponse}
    />
  );
};
