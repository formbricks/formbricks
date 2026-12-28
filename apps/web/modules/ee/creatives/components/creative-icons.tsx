"use client";

import {
  type LucideIcon,
  MegaphoneIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  PanelTopIcon,
  SparklesIcon,
  SquareSquareIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CreativeTypeZodType } from "@formbricks/api-v3-schemas";
import { cn } from "@/lib/cn";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import type { TCreativeIcon, TCreativeType } from "../types";

/** The icons are keyed by the mock's type names; the API's names map through this. */
const ICON_TYPES: Record<CreativeTypeZodType, TCreativeType> = {
  feedbackButton: "feedback_button",
  banner: "banner",
  popup: "popup",
};

export const CREATIVE_TYPE_ICONS: Record<TCreativeType, LucideIcon> = {
  feedback_button: MessageSquareIcon,
  banner: PanelTopIcon,
  // A dialog centred on the page, unlike the Banner's bar along its edge.
  popup: SquareSquareIcon,
};

export const CREATIVE_CONTENT_ICONS: Record<TCreativeIcon, LucideIcon> = {
  message_square: MessageSquareIcon,
  message_circle: MessageCircleIcon,
  megaphone: MegaphoneIcon,
  sparkles: SparklesIcon,
};

/** An icon that stands for a word: the word is its tooltip, and its text for screen readers. */
export const LabelledIcon = ({
  icon: Icon,
  label,
  className,
}: Readonly<{ icon: LucideIcon; label: string; className?: string }>) => (
  <TooltipRenderer tooltipContent={label} triggerClass="inline-flex shrink-0">
    <Icon className={cn("size-4 shrink-0", className)} aria-hidden="true" />
    <span className="sr-only">{label}</span>
  </TooltipRenderer>
);

/** The type's icon, set before a creative's name (list rows, the editor and summary headers). */
export const CreativeTypeIcon = ({
  type,
  className,
}: Readonly<{ type: CreativeTypeZodType; className?: string }>) => {
  const { t } = useTranslation();
  const labels: Record<CreativeTypeZodType, string> = {
    feedbackButton: t("workspace.creatives.type_feedback_button"),
    banner: t("workspace.creatives.type_banner"),
    popup: t("workspace.creatives.type_popup"),
  };
  return (
    <LabelledIcon
      icon={CREATIVE_TYPE_ICONS[ICON_TYPES[type]]}
      label={labels[type]}
      className={cn("text-slate-500", className)}
    />
  );
};
