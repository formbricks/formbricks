import { COLOR_DEFAULTS } from "@/lib/styling/constants";

/** What a share card sets. An empty field shows its fallback. */
export type TLinkPreviewShareCard = {
  title?: string | null;
  description?: string | null;
  imageUrl?: string | null;
};

/** What an empty share card field shows instead: the survey's own title and description. */
export type TLinkPreviewFallback = { title: string; description: string };

const orFallback = (value: string | null | undefined, fallback: string) => (value?.trim() ? value : fallback);

/** The generated card a link without an image gets, built like `getSurveyOpenGraphMetadata` builds it. */
const getGeneratedImageSrc = (title: string, brandColor: string | undefined) =>
  `/api/v1/client/og?brandColor=${encodeURIComponent(brandColor ?? COLOR_DEFAULTS.brandColor)}&name=${encodeURIComponent(title)}`;

/** What the link card shows for a share card: its own values, else the fallbacks a shared link gets. */
export const getLinkPreviewCard = ({
  shareCard,
  fallback,
  brandColor,
}: {
  shareCard: TLinkPreviewShareCard;
  fallback: TLinkPreviewFallback;
  brandColor?: string;
}) => {
  const title = orFallback(shareCard.title, fallback.title);
  return {
    title,
    description: orFallback(shareCard.description, fallback.description),
    imageSrc: orFallback(shareCard.imageUrl, getGeneratedImageSrc(title, brandColor)),
  };
};
