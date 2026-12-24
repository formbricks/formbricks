import type { TDistribution } from "./api-client";

/** The "New distribution" menu, in its order. */
export const NEW_DISTRIBUTION_TYPES: readonly TDistribution["type"][] = [
  "link",
  "qr_code",
  "social_post",
  "website_embed",
  "email_embed",
];
