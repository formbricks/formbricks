import type { TDistribution } from "./api-client";

/**
 * The "New distribution" menu, in its order. A type is offered once its editor exists: Website embed and
 * Email embed come with ENG-8352. Until then they show disabled.
 */
export const NEW_DISTRIBUTION_TYPES: readonly { type: TDistribution["type"]; available: boolean }[] = [
  { type: "link", available: true },
  { type: "qr_code", available: true },
  { type: "social_post", available: true },
  { type: "website_embed", available: false },
  { type: "email_embed", available: false },
];
