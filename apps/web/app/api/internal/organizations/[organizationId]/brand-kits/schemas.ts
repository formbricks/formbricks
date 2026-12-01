import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { CUSTOM_CSS_MAX_SOURCE_BYTES } from "@formbricks/types/custom-css";
import { ZLogo } from "@formbricks/types/styling";
import { ZWorkspaceStyling } from "@formbricks/types/workspace";
import { strictDeep } from "@/app/api/internal/lib/strict-schema";
import { WHITELABEL_IMAGE_URL_MAX_LENGTH } from "@/app/api/internal/organizations/[organizationId]/lib/limits";
import {
  WORKSPACE_LOGO_BG_COLOR_MAX_LENGTH,
  checkStylingValues,
} from "@/app/api/internal/workspaces/schemas";
import { BRAND_KIT_LOGO_PLACEMENTS } from "@/modules/brand-kits/lib/logo-placement";
import { BRAND_KIT_NAME_MAX_LENGTH } from "@/modules/brand-kits/types";

export const ZBrandKitsParams = z.object({ organizationId: ZId }).strict();

export const ZBrandKitParams = z.object({ organizationId: ZId, brandKitId: ZId }).strict();

/** The service trims the name and refuses a blank one (422). */
const ZBrandKitName = z
  .string()
  .max(BRAND_KIT_NAME_MAX_LENGTH)
  .refine((name) => !name.includes("\u0000"), { message: "Must not contain NUL characters." });

/** A new kit takes only a name: it starts with Formbricks' default theme, available in all workspaces. */
export const ZBrandKitCreateBody = z.object({ name: ZBrandKitName }).strict();

export type TBrandKitCreateBody = z.infer<typeof ZBrandKitCreateBody>;

const ZCssSource = z.string().max(CUSTOM_CSS_MAX_SOURCE_BYTES.workspace).nullable();

/**
 * The kit editor's Style tab save (and Rename). Each field left out stays as it is. `styling` is the whole
 * theme, the lock (`allowStyleOverwrite`) included, with no unknown key at any depth and the same bounds on
 * every string and number as the Appearance page's save. `logo: null` removes the logo; `customCss` is
 * source only, `null` removes it. `logoPlacement` is where link surveys show the logo (ENG-7668).
 * Favicon, link preview image and availability are later tickets (ENG-7666/7667).
 */
export const ZBrandKitUpdateBody = strictDeep(
  z.object({
    name: ZBrandKitName.optional(),
    styling: ZWorkspaceStyling.optional(),
    logo: ZLogo.extend({
      url: ZLogo.shape.url.unwrap().max(WHITELABEL_IMAGE_URL_MAX_LENGTH).optional(),
      bgColor: z.string().max(WORKSPACE_LOGO_BG_COLOR_MAX_LENGTH).optional(),
    })
      .nullable()
      .optional(),
    customCss: z.object({ light: ZCssSource, dark: ZCssSource }).nullable().optional(),
    logoPlacement: z.enum(BRAND_KIT_LOGO_PLACEMENTS).optional(),
  })
)
  .superRefine((body, ctx) => {
    if (body.styling) checkStylingValues(body.styling, ["styling"], ctx);
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: "Send at least one of name, styling, logo, customCss or logoPlacement.",
  });

export type TBrandKitUpdateBody = z.infer<typeof ZBrandKitUpdateBody>;
