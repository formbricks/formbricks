import type { TPopupOpener } from "./popup-opener-api";
import type { TSummaryStatus } from "./summary";

/**
 * Pausing, closing or archiving a Pop-up takes the creatives that open it off the site: they show as
 * Paused with their Pop-up until it is Active again. The author confirms first, with every one of them
 * named, as pausing or closing a survey that creatives open asks (`survey-side.ts`).
 */

export type TPopupTakedownKind = "pause" | "close" | "archive";

export type TPopupTakedownPlan = Readonly<{
  kind: TPopupTakedownKind;
  /** Every creative that opens the Pop-up (drafts and paused ones too), in the order given. */
  openers: readonly TPopupOpener[];
  /** The openers couldn't be read: the author may still stop the Pop-up, told the list is unknown. */
  isOpenerListUnknown?: boolean;
}>;

/** What a status change does to a Pop-up's openers: a pause or a close takes them down, a resume doesn't. */
export const getPopupTakedownKind = (to: TSummaryStatus): TPopupTakedownKind | null => {
  if (to === "paused") return "pause";
  if (to === "completed") return "close";
  return null;
};

/**
 * The confirmation a change to a Pop-up needs, or `null` when it needs none: the creative is no Pop-up,
 * the change doesn't take it down, or no creative opens it.
 */
export const planPopupTakedown = ({
  type,
  kind,
  openers,
}: Readonly<{
  type: string;
  kind: TPopupTakedownKind | null;
  openers: readonly TPopupOpener[];
}>): TPopupTakedownPlan | null =>
  type === "popup" && kind && openers.length > 0 ? { kind, openers: [...openers] } : null;

/**
 * The confirmation when the openers can't be read: stopping a Pop-up never waits on that list, so the
 * author confirms without it, told that any creative opening it goes off the site too.
 */
export const planUnknownPopupTakedown = (kind: TPopupTakedownKind): TPopupTakedownPlan => ({
  kind,
  openers: [],
  isOpenerListUnknown: true,
});
