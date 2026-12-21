"use client";

import Image from "next/image";
import { useTranslation } from "react-i18next";
import { type TLinkPreviewFallback, type TLinkPreviewShareCard, getLinkPreviewCard } from "./card";

const FORMBRICKS_FAVICON = "/favicon/favicon-32x32.png";

export interface LinkPreviewProps {
  /** The share card as edited, unsaved, so the card follows each change. */
  shareCard: TLinkPreviewShareCard;
  fallback: TLinkPreviewFallback;
  /** The generated card's color when the share card has no image. */
  brandColor?: string;
  /** The host a chat app shows under the image. */
  domain: string;
  /** `null`: Formbricks' own favicon. */
  faviconUrl: string | null;
}

/**
 * How a shared survey link looks outside the survey (ENG-7400): the card a chat app unfurls (image at
 * 1200 × 630, domain, title, one line of description) and, under it, the browser tab with favicon and
 * title. One neutral card, light only: chat apps pick their own colors. Shared by the brand kit editor and
 * the distribution editor (ENG-8080).
 */
export const LinkPreview = ({
  shareCard,
  fallback,
  brandColor,
  domain,
  faviconUrl,
}: Readonly<LinkPreviewProps>) => {
  const { t } = useTranslation();
  const card = getLinkPreviewCard({ shareCard, fallback, brandColor });

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-6 overflow-y-auto p-6">
      <figure className="w-full max-w-md overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <figcaption className="sr-only">{t("workspace.look.link_preview_shared_link")}</figcaption>
        {/* Unoptimized: the generated card is a dynamic route and the kit's image a storage URL. */}
        <Image
          src={card.imageSrc}
          alt={t("workspace.look.link_preview_image_alt")}
          width={1200}
          height={630}
          unoptimized
          className="aspect-[1200/630] w-full bg-slate-100 object-cover"
        />
        <div className="space-y-0.5 border-t border-slate-200 px-4 py-3">
          <p className="truncate text-xs tracking-wide text-slate-500 [font-variant:small-caps]">{domain}</p>
          <p className="truncate text-sm font-semibold text-slate-900">{card.title}</p>
          <p className="truncate text-sm text-slate-600">{card.description}</p>
        </div>
      </figure>

      <div className="w-full max-w-md rounded-t-lg border border-b-0 border-slate-300 bg-slate-100 px-3 pt-2">
        <div className="flex w-56 max-w-full items-center gap-2 rounded-t-md bg-white px-3 py-2 text-sm text-slate-700 shadow-sm">
          <Image
            src={faviconUrl ?? FORMBRICKS_FAVICON}
            alt=""
            width={16}
            height={16}
            unoptimized
            className="size-4 shrink-0 object-contain"
          />
          <span className="truncate">{card.title}</span>
        </div>
      </div>
    </div>
  );
};
