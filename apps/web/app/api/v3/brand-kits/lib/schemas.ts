import { z } from "zod";
import {
  ZBrandKitCreateBody,
  ZBrandKitUpdateBody,
} from "@/app/api/internal/organizations/[organizationId]/brand-kits/schemas";
import { BRAND_KIT_LIST_PAGE_MAX } from "@/modules/brand-kits/types";

/**
 * v3 Brand Kits request schemas (ENG-7670). The bodies are the kit pages' own (the internal routes'), so
 * both surfaces refuse and bound the same values: styling with no unknown key at any depth, the logo,
 * custom CSS source, favicon and link preview image URLs, logo placement and availability.
 */
/** A cursor carries a kit name (at most 100 characters), base64url-encoded with room for multibyte ones. */
const BRAND_KIT_CURSOR_MAX_LENGTH = 600;

/** The list's page: `limit` kits (at most `BRAND_KIT_LIST_PAGE_MAX`) after `cursor`. */
export const ZV3BrandKitListQuery = z
  .object({
    organizationId: z.cuid2(),
    limit: z.coerce.number().int().min(1).max(BRAND_KIT_LIST_PAGE_MAX).default(BRAND_KIT_LIST_PAGE_MAX),
    cursor: z.string().min(1).max(BRAND_KIT_CURSOR_MAX_LENGTH).optional(),
  })
  .strict();

export const ZV3BrandKitParams = z.object({ brandKitId: z.cuid2() }).strict();

/** A new kit takes a name in an organization; it starts with Formbricks' theme, available everywhere. */
export const ZV3BrandKitCreateBody = z
  .object({ organizationId: z.cuid2(), name: ZBrandKitCreateBody.shape.name })
  .strict();

export type TV3BrandKitCreateBody = z.infer<typeof ZV3BrandKitCreateBody>;

/** Each field left out stays as it is; see `ZBrandKitUpdateBody`. */
export const ZV3BrandKitPatchBody = ZBrandKitUpdateBody;

export type TV3BrandKitPatchBody = z.infer<typeof ZV3BrandKitPatchBody>;
