import { z } from "zod";
import {
  ZBrandKitCreateBody,
  ZBrandKitUpdateBody,
} from "@/app/api/internal/organizations/[organizationId]/brand-kits/schemas";

/**
 * v3 Brand Kits request schemas (ENG-7670). The bodies are the kit pages' own (the internal routes'), so
 * both surfaces refuse and bound the same values: styling with no unknown key at any depth, the logo,
 * custom CSS source, favicon and link preview image URLs, logo placement and availability.
 */
export const ZV3BrandKitListQuery = z.object({ organizationId: z.cuid2() }).strict();

export const ZV3BrandKitParams = z.object({ brandKitId: z.cuid2() }).strict();

/** A new kit takes a name in an organization; it starts with Formbricks' theme, available everywhere. */
export const ZV3BrandKitCreateBody = z
  .object({ organizationId: z.cuid2(), name: ZBrandKitCreateBody.shape.name })
  .strict();

export type TV3BrandKitCreateBody = z.infer<typeof ZV3BrandKitCreateBody>;

/** Each field left out stays as it is; see `ZBrandKitUpdateBody`. */
export const ZV3BrandKitPatchBody = ZBrandKitUpdateBody;

export type TV3BrandKitPatchBody = z.infer<typeof ZV3BrandKitPatchBody>;
