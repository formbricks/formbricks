import type { TDistribution } from "./api-client";

/**
 * What a distribution's editor shows besides its name and the Protection and Finish later cards, which every
 * type has. Only a Link holds invites, so only it chooses who may answer, and only a Link has a pretty URL:
 * the API refuses both on other types.
 */
export type TEditorLayout = {
  whoMayAnswer: boolean;
  shareCard: boolean;
  prettyUrl: boolean;
  /**
   * The preview beside the cards: the share card as a chat app unfurls it, the QR code to print, or an
   * embed's preview above the code to paste.
   */
  preview: "link_preview" | "qr_code" | "website_embed" | "email_embed";
};

const EDITOR_LAYOUTS: Partial<Record<TDistribution["type"], TEditorLayout>> = {
  link: { whoMayAnswer: true, shareCard: true, prettyUrl: true, preview: "link_preview" },
  qr_code: { whoMayAnswer: false, shareCard: false, prettyUrl: false, preview: "qr_code" },
  social_post: { whoMayAnswer: false, shareCard: true, prettyUrl: false, preview: "link_preview" },
  // An embed is never shared as a link, so it has no share card.
  website_embed: { whoMayAnswer: false, shareCard: false, prettyUrl: false, preview: "website_embed" },
  email_embed: { whoMayAnswer: false, shareCard: false, prettyUrl: false, preview: "email_embed" },
};

/** The editor for a type, or null while that type has none. */
export const getEditorLayout = (type: TDistribution["type"]): TEditorLayout | null =>
  EDITOR_LAYOUTS[type] ?? null;
