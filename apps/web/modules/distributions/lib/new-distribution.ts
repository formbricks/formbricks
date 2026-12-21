import type { TDistribution } from "./api-client";

/**
 * The "New distribution" menu, in its order. A type is offered once its editor exists: QR code and Social
 * post come with ENG-8351. Until then they show disabled.
 */
export const NEW_DISTRIBUTION_TYPES: readonly { type: TDistribution["type"]; available: boolean }[] = [
  { type: "link", available: true },
  { type: "qr_code", available: false },
  { type: "social_post", available: false },
  { type: "website_embed", available: true },
  { type: "email_embed", available: true },
];
