import {
  CalendarClockIcon,
  CheckCircle2Icon,
  HelpCircleIcon,
  Link2OffIcon,
  PauseCircleIcon,
} from "lucide-react";
import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import { TSurveyClosedMessage } from "@formbricks/types/surveys/types";
import { getTranslate } from "@/lingodotdev/server";
import type { TLinkPauseReason } from "@/modules/survey/lib/survey-link";
import { Button } from "@/modules/ui/components/button";
import footerLogo from "../lib/footerlogo.svg";

export const SurveyInactive = async ({
  status,
  pauseReason = "paused",
  surveyClosedMessage,
  workspace,
}: {
  /**
   * `invite link invalid` and `invite link revoked` are a survey invite's (spec 5.1, ADR 0093): the first
   * for a token that matches no invite, the second for a revoked one. Neither names the survey.
   */
  readonly status:
    | "paused"
    | "completed"
    | "link invalid"
    | "response submitted"
    | "link expired"
    | "invite link invalid"
    | "invite link revoked";
  /** Why a `paused` link is closed; the survey itself being paused by default. */
  readonly pauseReason?: TLinkPauseReason;
  readonly surveyClosedMessage?: TSurveyClosedMessage | null;
  readonly workspace?: { linkSurveyBranding: boolean };
}) => {
  const t = await getTranslate();
  const paused = {
    paused: { Icon: PauseCircleIcon, heading: t("s.paused_heading"), description: t("s.paused") },
    scheduled: {
      Icon: CalendarClockIcon,
      heading: t("common.survey_scheduled"),
      description: t("s.scheduled"),
    },
    draft: { Icon: CalendarClockIcon, heading: t("s.not_open_heading"), description: t("s.not_open") },
    archived: {
      Icon: Link2OffIcon,
      heading: t("s.link_retired_heading"),
      description: t("s.link_retired"),
    },
  }[pauseReason];
  const icons = {
    paused: <paused.Icon className="size-20" />,
    completed: <CheckCircle2Icon className="size-20" />,
    "link invalid": <HelpCircleIcon className="size-20" />,
    "response submitted": <CheckCircle2Icon className="size-20" />,
    "link expired": <CalendarClockIcon className="size-20" />,
    "invite link invalid": <HelpCircleIcon className="size-20" />,
    "invite link revoked": <Link2OffIcon className="size-20" />,
  };

  const descriptions = {
    paused: paused.description,
    completed: t("s.completed"),
    "link invalid": t("s.link_invalid"),
    "response submitted": t("s.response_submitted"),
    "link expired": t("c.link_expired_description"),
    "invite link invalid": t("s.invite_link_invalid"),
    "invite link revoked": t("s.invite_link_revoked"),
  };
  const headings = {
    paused: paused.heading,
    completed: t("s.completed_heading"),
    "link invalid": t("s.link_not_valid"),
    "response submitted": t("s.survey_already_answered_heading"),
    "link expired": t("c.link_expired_heading"),
    "invite link invalid": t("s.link_not_valid"),
    "invite link revoked": t("s.invite_link_revoked_heading"),
  };

  const title =
    (status === "completed" || status === "link expired") && surveyClosedMessage
      ? surveyClosedMessage.heading
      : headings[status];

  const description =
    status === "completed" && surveyClosedMessage ? surveyClosedMessage.subheading : descriptions[status];

  const showCTA =
    status !== "link invalid" &&
    status !== "link expired" &&
    status !== "response submitted" &&
    status !== "invite link invalid" &&
    status !== "invite link revoked" &&
    ((status !== "paused" && status !== "completed") || !workspace || workspace.linkSurveyBranding) &&
    !(status === "completed" && surveyClosedMessage);

  return (
    <div className="flex h-full flex-col items-center justify-between bg-linear-to-br from-slate-200 to-slate-50 px-4 py-8 text-center">
      <div className="my-auto flex flex-col items-center gap-y-3 text-slate-300">
        {icons[status]}
        <h1 className="text-4xl font-bold text-slate-800">{title}</h1>
        <p className="text-lg leading-10 text-slate-500">{description}</p>
        {showCTA && (
          <Button className="mt-2" asChild>
            <Link href="https://formbricks.com?utm_source=formbricks-app&utm_medium=survey&utm_campaign=create_your_own_cta">
              {t("s.create_your_own")}
            </Link>
          </Button>
        )}
      </div>
      {(!workspace || workspace.linkSurveyBranding) && (
        <div>
          <Link href="https://formbricks.com?utm_source=formbricks-app&utm_medium=survey&utm_campaign=powered_by_badge">
            <Image src={footerLogo as StaticImageData} alt="Brand logo" className="mx-auto w-40" />
          </Link>
        </div>
      )}
    </div>
  );
};
