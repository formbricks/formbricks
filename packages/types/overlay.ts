// Custom overlay colour and opacity for modal (app) surveys. They sit next to the `overlay` enum
// instead of extending it: the iOS SDK (1.2.0–2.2.0) decodes that enum with Codable, so a new value
// would break decoding of the whole environment response. Keep this file to schemas; the helpers live
// in `./overlay-appearance`.
import { z } from "zod";
import { OVERLAY_COLOR_PATTERN, OVERLAY_OPACITY_MAX, OVERLAY_OPACITY_MIN } from "./overlay-appearance";

export {
  OVERLAY_OPACITY_MAX,
  OVERLAY_OPACITY_MIN,
  OVERLAY_PRESETS,
  getOverlayBackground,
  getOverlayPreset,
  isCustomOverlay,
  resolveOverlayAppearance,
  type TResolvedOverlayAppearance,
} from "./overlay-appearance";

export const ZOverlayColor = z.string().regex(OVERLAY_COLOR_PATTERN);

export const ZOverlayOpacity = z.int().min(OVERLAY_OPACITY_MIN).max(OVERLAY_OPACITY_MAX);

// null means "use the preset's value".
export const ZOverlayAppearance = z.object({
  color: ZOverlayColor.nullable(),
  opacity: ZOverlayOpacity.nullable(),
});
export type TOverlayAppearance = z.infer<typeof ZOverlayAppearance>;
