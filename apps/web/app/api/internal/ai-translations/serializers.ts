import type { TAIUnavailableReason } from "@/lib/ai/service";

/**
 * Whether the survey and creative editors may offer AI translation, and if not, why — the reason picks the message and
 * the upgrade or settings link the editor shows. `read_only` is never answered here: a caller
 * without write access to the workspace gets a 403, as from the translate call.
 */
export type TAITranslationAvailabilityResource =
  | { available: true }
  | { available: false; reason: Exclude<TAIUnavailableReason, "read_only"> };

/**
 * The translated texts, keyed by the field paths the request named. When some of the request's model
 * calls failed and others did not, the texts that did translate come back with the failure's `errorCode`.
 */
export type TAITranslationResource = { translations: Record<string, string>; errorCode?: string };
