import { z } from "zod";
import {
  ZV3BrandKitCreateBody,
  ZV3BrandKitListQuery,
  ZV3BrandKitPatchBody,
} from "@/app/api/v3/brand-kits/lib/schemas";
import { BRAND_KIT_LIST_PAGE_MAX, BRAND_KIT_NAME_MAX_LENGTH } from "@/modules/brand-kits/types";
import { confirmArgument } from "./confirm-argument";

/**
 * Input schemas for the brand kit tools (ENG-7674). Each maps onto one v3 Brand Kits operation
 * (`app/api/v3/brand-kits`, `PATCH /api/v3/workspaces/{workspaceId}`), which owns access and validation;
 * these give an agent the shape and bounds and reject unknown keys.
 */

const organizationIdField = z
  .cuid2()
  .describe("Organization ID (organizationId from list_workspaces) whose brand kits to use.");

const brandKitIdField = z.cuid2().describe("Brand kit ID (id from list_brand_kits).");

export const ZMcpListBrandKitsInput = z.strictObject({
  organizationId: organizationIdField,
  limit: ZV3BrandKitListQuery.shape.limit.describe(
    `Kits per page, at most ${BRAND_KIT_LIST_PAGE_MAX} (the default).`
  ),
  cursor: ZV3BrandKitListQuery.shape.cursor.describe(
    "meta.nextCursor from the previous page; omit for the first page. A null nextCursor means the last page."
  ),
});
export type TMcpListBrandKitsInput = z.infer<typeof ZMcpListBrandKitsInput>;

export const ZMcpBrandKitIdInput = z.strictObject({ brandKitId: brandKitIdField });
export type TMcpBrandKitIdInput = z.infer<typeof ZMcpBrandKitIdInput>;

export const ZMcpCreateBrandKitInput = z.strictObject({
  organizationId: organizationIdField,
  name: ZV3BrandKitCreateBody.shape.name.describe(
    `Name of the new kit, unique in the organization, at most ${BRAND_KIT_NAME_MAX_LENGTH} characters.`
  ),
});
export type TMcpCreateBrandKitInput = z.infer<typeof ZMcpCreateBrandKitInput>;

/** The v3 patch body as `data`, kept whole so its refinements (at least one field, styling bounds) apply. */
export const ZMcpPatchBrandKitInput = z.strictObject({
  brandKitId: brandKitIdField,
  data: ZV3BrandKitPatchBody.describe(
    "Fields to change; each one left out stays as it is. `styling` is the whole theme, its lock (`allowStyleOverwrite`) included. `logo`, `customCss` ({ light, dark } source), `faviconUrl` and `linkPreviewImageUrl` take null to remove. Images are http(s) URLs or storage paths (/storage/…) of a workspace of the kit's organization; a new stored image of another organization's workspace is a 422 brand_kit_image_location naming the field. `availability` is { type: 'all' } or { type: 'workspaces', workspaceIds }. `email` is the kit's style for respondent emails and is merged: each field left out stays, null follows the survey style again, and `email: null` resets all of it. Its fields: `logo` ({ type: 'survey' } follows the kit's logo, { type: 'custom', url } with the same rules as the other images, { type: 'none' }), the hex colors `brand` (button and links), `brandText` (text on the button), `cardBackground`, `cardText`, `canvasBackground` and `canvasText` (text around the card), `footer`, HTML kept to bold, italic and links (http(s) only) and line breaks; anything else is removed, `font` (an email-safe font key: system, arial, helvetica, verdana, tahoma, trebuchet, georgia, times or courier; null is the system font; it never follows the survey style), and `styleSurveyEmails` (boolean: false keeps the survey's follow-ups and verification email in the Formbricks look, null turns the style back on for them; workflow Send email steps always use the style). Footer text has at most 2000 visible characters and 10000 of HTML (400). Pass the updatedAt from get_brand_kit as `expectedUpdatedAt`: if the kit changed since, nothing is saved (409 brand_kit_changed); read it again and retry."
  ),
});
export type TMcpPatchBrandKitInput = z.infer<typeof ZMcpPatchBrandKitInput>;

export const ZMcpDeleteBrandKitInput = ZMcpBrandKitIdInput.extend({ confirm: confirmArgument });
export type TMcpDeleteBrandKitInput = z.infer<typeof ZMcpDeleteBrandKitInput>;

/** The optional precondition of the set-default tools, as the v3 PATCH bodies take it. */
const expectedUpdatedAtField = (owner: "workspace" | "organization") =>
  z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      `Optional: the ${owner}'s updatedAt from your last read. If the ${owner} changed since, nothing is saved (409); read it again and retry. Omit to set the kit regardless.`
    );

export const ZMcpSetWorkspaceDefaultBrandKitInput = z.strictObject({
  workspaceId: z.cuid2().describe("Workspace ID (from list_workspaces) whose default kit to set."),
  brandKitId: brandKitIdField.describe(
    "Brand kit to make the Workspace default kit. It must be available in the workspace."
  ),
  expectedUpdatedAt: expectedUpdatedAtField("workspace"),
});
export type TMcpSetWorkspaceDefaultBrandKitInput = z.infer<typeof ZMcpSetWorkspaceDefaultBrandKitInput>;

export const ZMcpSetOrganizationDefaultBrandKitInput = z.strictObject({
  organizationId: organizationIdField,
  brandKitId: brandKitIdField.describe("Brand kit of the organization to make its Organization default kit."),
  expectedUpdatedAt: expectedUpdatedAtField("organization"),
});
export type TMcpSetOrganizationDefaultBrandKitInput = z.infer<typeof ZMcpSetOrganizationDefaultBrandKitInput>;
