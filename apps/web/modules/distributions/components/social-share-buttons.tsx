"use client";

import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { FacebookIcon } from "@/modules/ui/components/icons/facebook-icon";
import { LinkedinIcon } from "@/modules/ui/components/icons/linkedin-icon";
import { RedditIcon } from "@/modules/ui/components/icons/reddit-icon";
import { ThreadsIcon } from "@/modules/ui/components/icons/threads-icon";
import { XIcon } from "@/modules/ui/components/icons/x-icon";
import { type TSocialNetwork, getSocialShareLinks } from "../lib/social-share";

// Brand names, the same in every language.
export const SOCIAL_NETWORK_BRANDS: Record<TSocialNetwork, { name: string; Icon: ComponentType }> = {
  linkedin: { name: "LinkedIn", Icon: LinkedinIcon },
  threads: { name: "Threads", Icon: ThreadsIcon },
  facebook: { name: "Facebook", Icon: FacebookIcon },
  reddit: { name: "Reddit", Icon: RedditIcon },
  x: { name: "X", Icon: XIcon },
};

/** A Social post's share buttons (mock screen 10b): each opens a network's share page with the tagged link. */
export const SocialShareButtons = ({ link, text }: Readonly<{ link: string; text: string }>) => {
  const { t } = useTranslation();

  return (
    <fieldset className="flex flex-wrap gap-4">
      <legend className="sr-only">
        {t("workspace.surveys.distributions.social_post.share_buttons_label")}
      </legend>
      {getSocialShareLinks(link, text).map(({ network, shareUrl }) => {
        const { name, Icon } = SOCIAL_NETWORK_BRANDS[network];
        return (
          <Button
            key={network}
            variant="outline"
            className="w-fit bg-white"
            onClick={() =>
              window.open(
                shareUrl,
                "share-dialog",
                "width=1024,height=768,location=no,toolbar=no,status=no,menubar=no,scrollbars=yes,resizable=yes,noopener=yes,noreferrer=yes"
              )
            }>
            {name}
            <Icon />
          </Button>
        );
      })}
    </fieldset>
  );
};
