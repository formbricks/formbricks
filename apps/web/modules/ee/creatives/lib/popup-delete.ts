import { z } from "zod";
import { V3ApiError } from "@/modules/api/lib/v3-client";

/** A creative that stops a Pop-up from being deleted: a Feedback button or Banner that opens it. */
export type TPopupDeleteBlocker = Readonly<{ id: string; name: string }>;

const POPUP_HAS_LINKED_CREATIVES = "popup_has_linked_creatives";

// `problemPopupHasLinkedCreatives`'s `details`; the problem schemas aren't generated, so it is read here.
const ZPopupLinkedCreativesDetails = z.object({
  creatives: z.array(z.object({ id: z.string(), name: z.string() })),
});

/**
 * The creatives that refused a Pop-up delete (409 `popup_has_linked_creatives`), or `null` when the error
 * is anything else. A refusal whose `details` can't be read still counts, naming no one. The list reads
 * the openers before it asks; this covers one that started opening it since.
 */
export const getPopupDeleteBlockers = (error: unknown): TPopupDeleteBlocker[] | null => {
  if (!(error instanceof V3ApiError) || error.code !== POPUP_HAS_LINKED_CREATIVES) return null;
  const details = ZPopupLinkedCreativesDetails.safeParse(error.details);
  return details.success ? details.data.creatives : [];
};
