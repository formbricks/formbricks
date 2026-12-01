import { z } from "zod";
import { ZId, ZStorageUrl } from "@formbricks/types/common";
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
import { BRAND_KIT_AVAILABILITY_MAX_WORKSPACES, BRAND_KIT_NAME_MAX_LENGTH } from "@/modules/brand-kits/types";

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

/**
 * Where the kit can be picked (ENG-7666): all workspaces, or at least one selected workspace, each named
 * once. A kit available nowhere is refused: it could not stay any workspace's default.
 */
const ZBrandKitAvailability = z.discriminatedUnion("type", [
  z.object({ type: z.literal("all") }).strict(),
  z
    .object({
      type: z.literal("workspaces"),
      workspaceIds: z
        .array(ZId)
        .min(1)
        .max(BRAND_KIT_AVAILABILITY_MAX_WORKSPACES)
        .refine((ids) => new Set(ids).size === ids.length, { message: "Name each workspace once." }),
    })
    .strict(),
]);

const ZCssSource = z.string().max(CUSTOM_CSS_MAX_SOURCE_BYTES.workspace).nullable();

/** A kit image (favicon, link preview image): an uploaded image's storage path, or an http(s) URL. */
const ZKitImageUrl = ZStorageUrl.max(WHITELABEL_IMAGE_URL_MAX_LENGTH).nullable().optional();

/**
 * The kit editor's Style tab save (and Rename). Each field left out stays as it is. `styling` is the whole
 * theme, the lock (`allowStyleOverwrite`) included, with no unknown key at any depth and the same bounds on
 * every string and number as the Appearance page's save. `logo: null` removes the logo; `customCss` is
 * source only, `null` removes it. `faviconUrl` and `linkPreviewImageUrl` (ENG-7667): `null` removes one;
 * a new one needs a plan that can remove branding. `logoPlacement` is where link surveys show the logo
 * (ENG-7668). `availability` is the Settings tab's (ENG-7666); its lock is `styling.allowStyleOverwrite`.
 * `expectedUpdatedAt` is the kit's `updatedAt` from the caller's last read: a kit changed since answers 409
 * `brand_kit_changed` and nothing is written (CODING_STANDARDS "API Design"). The editor always sends it.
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
    availability: ZBrandKitAvailability.optional(),
    logoPlacement: z.enum(BRAND_KIT_LOGO_PLACEMENTS).optional(),
    faviconUrl: ZKitImageUrl,
    linkPreviewImageUrl: ZKitImageUrl,
    expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
  })
)
  .superRefine((body, ctx) => {
    if (body.styling) checkStylingValues(body.styling, ["styling"], ctx);
  })
  .refine(({ expectedUpdatedAt: _precondition, ...fields }) => Object.values(fields).some((value) => value !== undefined), {
    message:
      "Send at least one of name, styling, logo, customCss, logoPlacement, faviconUrl, linkPreviewImageUrl or availability.",
  });

export type TBrandKitUpdateBody = z.infer<typeof ZBrandKitUpdateBody>;

/** `PUT /api/internal/organizations/{organizationId}/default-brand-kit`: the kit to make the default. */
export const ZOrganizationDefaultBrandKitBody = z.object({ brandKitId: ZId }).strict();

export type TOrganizationDefaultBrandKitBody = z.infer<typeof ZOrganizationDefaultBrandKitBody>;

export type TOrganizationDefaultBrandKitResource = { organizationId: string; defaultBrandKitId: string };
