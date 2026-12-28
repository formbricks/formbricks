"use client";

import type { TFunction } from "i18next";
import { CodeXmlIcon, LinkIcon, type LucideIcon, MailIcon, QrCodeIcon, Share2Icon } from "lucide-react";
import type { TDistribution } from "../lib/api-client";

const TYPE_ICONS: Record<TDistribution["type"], LucideIcon> = {
  link: LinkIcon,
  qr_code: QrCodeIcon,
  social_post: Share2Icon,
  website_embed: CodeXmlIcon,
  email_embed: MailIcon,
};

// Literal `t()` calls, so the translation scan sees every key.
export const getDistributionTypeLabel = (type: TDistribution["type"], t: TFunction): string => {
  switch (type) {
    case "link":
      return t("workspace.surveys.distributions.type_link");
    case "qr_code":
      return t("workspace.surveys.distributions.type_qr_code");
    case "social_post":
      return t("workspace.surveys.distributions.type_social_post");
    case "website_embed":
      return t("workspace.surveys.distributions.type_website_embed");
    case "email_embed":
      return t("workspace.surveys.distributions.type_email_embed");
  }
  throw new Error("Unhandled distribution type", { cause: type satisfies never });
};

export const DistributionTypeIcon = ({ type }: Readonly<{ type: TDistribution["type"] }>) => {
  const Icon = TYPE_ICONS[type];
  return <Icon className="size-4 shrink-0 text-slate-500" aria-hidden="true" />;
};
