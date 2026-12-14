import { z } from "zod";
import { ZId, ZStorageUrl } from "@formbricks/types/common";
import { CUSTOM_CSS_MAX_SOURCE_BYTES } from "@formbricks/types/custom-css";
import { getMimeTypeForFileName } from "@formbricks/types/storage";
import { ZLogo } from "@formbricks/types/styling";
import { ZWorkspaceStyling } from "@formbricks/types/workspace";
import { strictDeep } from "@/app/api/internal/lib/strict-schema";
import { WHITELABEL_IMAGE_URL_MAX_LENGTH } from "@/app/api/internal/organizations/[organizationId]/lib/limits";
import {
  WORKSPACE_LOGO_BG_COLOR_MAX_LENGTH,
  checkStylingValues,
} from "@/app/api/internal/workspaces/schemas";
import {
  BRAND_KIT_EMAIL_FOOTER_HTML_MAX_LENGTH,
  BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH,
  ZBrandKitEmailLogo,
  ZBrandKitEmailStyle,
  getEmailFooterVisibleLength,
} from "@/modules/brand-kits/email-style";
import { sanitizeBrandKitEmailFooter } from "@/modules/brand-kits/lib/email-footer";
import { BRAND_KIT_LOGO_PLACEMENTS } from "@/modules/brand-kits/lib/logo-placement";
import {
  BRAND_KIT_AVAILABILITY_MAX_WORKSPACES,
  BRAND_KIT_IMAGE_EXTENSIONS,
  BRAND_KIT_UPLOAD_FILE_NAME_MAX_LENGTH,
} from "@/modules/brand-kits/types";

export const ZBrandKitsParams = z.object({ organizationId: ZId }).strict();

export const ZBrandKitParams = z.object({ organizationId: ZId, brandKitId: ZId }).strict();

/**
 * `DELETE …/brand-kits/{brandKitId}`: the kit its surveys, Workspace default kits and the Organization
 * default kit move to. Without it a kit in use is refused.
 */
export const ZBrandKitDeleteQuery = z.object({ replacementBrandKitId: ZId.optional() }).strict();

/**
 * The service trims the name and refuses a blank one (422). Its length cap is not a schema check, which
 * would answer 400: `brandKitNameLimitProblem` answers 422 naming the limit (CODING_STANDARDS "Input
 * Limits"); the body's byte limit bounds what reaches it.
 */
const ZBrandKitName = z
  .string()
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
 * The kit's email style (ADR 0099), merged into the stored one: each field left out stays, `null` follows
 * the survey style again, and `email: null` resets every field. Colors are hex; an own logo has the same
 * URL rules and bound as the kit's other images.
 */
const ZBrandKitEmailFields = ZBrandKitEmailStyle.extend({
  logo: z
    .discriminatedUnion("type", [
      ZBrandKitEmailLogo.options[0],
      ZBrandKitEmailLogo.options[1].extend({
        url: ZBrandKitEmailLogo.options[1].shape.url.max(WHITELABEL_IMAGE_URL_MAX_LENGTH),
      }),
      ZBrandKitEmailLogo.options[2],
    ])
    .nullish(),
});
const ZBrandKitEmailBody = ZBrandKitEmailFields.nullish();

/** The kit's logo: `null` removes it. */
const ZBrandKitLogoBody = ZLogo.extend({
  url: ZLogo.shape.url.unwrap().max(WHITELABEL_IMAGE_URL_MAX_LENGTH).optional(),
  bgColor: z.string().max(WORKSPACE_LOGO_BG_COLOR_MAX_LENGTH).optional(),
}).nullable();

/**
 * The footer is checked as it will be stored, sanitized (`sanitizeBrandKitEmailFooter`): its visible text
 * and its HTML each within their limit. The raw input is bounded first (`ZBrandKitEmailStyle`).
 */
const checkEmailFooter = (footer: string, ctx: z.RefinementCtx): void => {
  // Already refused by the raw bound, and not worth sanitizing.
  if (footer.length > BRAND_KIT_EMAIL_FOOTER_HTML_MAX_LENGTH) return;
  const sanitized = sanitizeBrandKitEmailFooter(footer);
  if (sanitized === null) return;
  if (getEmailFooterVisibleLength(sanitized) > BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH) {
    ctx.addIssue({
      code: "custom",
      path: ["email", "footer"],
      message: `The footer text can have at most ${BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH} characters.`,
    });
  } else if (sanitized.length > BRAND_KIT_EMAIL_FOOTER_HTML_MAX_LENGTH) {
    ctx.addIssue({
      code: "custom",
      path: ["email", "footer"],
      message: `The footer HTML can have at most ${BRAND_KIT_EMAIL_FOOTER_HTML_MAX_LENGTH} characters once sanitized.`,
    });
  }
};

/**
 * The kit editor's Style tab save (and Rename). Each field left out stays as it is. `styling` is the whole
 * theme, the lock (`allowStyleOverwrite`) included, with no unknown key at any depth and the same bounds on
 * every string and number as the Appearance page's save. `logo: null` removes the logo; `customCss` is
 * source only, `null` removes it. `faviconUrl` and `linkPreviewImageUrl` (ENG-7667): `null` removes one;
 * a new one needs a plan that can remove branding. `logoPlacement` is where link surveys show the logo
 * (ENG-7668). `availability` is the Settings tab's (ENG-7666); its lock is `styling.allowStyleOverwrite`.
 * `email` is the Email tab's (ENG-7911): footer HTML is sanitized on write to bold, italic, links and line
 * breaks. `expectedUpdatedAt` is the kit's `updatedAt` from the caller's last read: a kit changed since answers 409
 * `brand_kit_changed` and nothing is written (CODING_STANDARDS "API Design"). The editor always sends it.
 */
export const ZBrandKitUpdateBody = strictDeep(
  z.object({
    name: ZBrandKitName.optional(),
    styling: ZWorkspaceStyling.optional(),
    logo: ZBrandKitLogoBody.optional(),
    customCss: z.object({ light: ZCssSource, dark: ZCssSource }).nullable().optional(),
    availability: ZBrandKitAvailability.optional(),
    logoPlacement: z.enum(BRAND_KIT_LOGO_PLACEMENTS).optional(),
    faviconUrl: ZKitImageUrl,
    linkPreviewImageUrl: ZKitImageUrl,
    email: ZBrandKitEmailBody,
    expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
  })
)
  .superRefine((body, ctx) => {
    if (body.styling) checkStylingValues(body.styling, ["styling"], ctx);
    if (typeof body.email?.footer === "string") checkEmailFooter(body.email.footer, ctx);
  })
  .refine(
    ({ expectedUpdatedAt: _precondition, ...fields }) =>
      Object.values(fields).some((value) => value !== undefined),
    {
      message:
        "Send at least one of name, styling, logo, customCss, logoPlacement, faviconUrl, linkPreviewImageUrl, availability or email.",
    }
  );

export type TBrandKitUpdateBody = z.infer<typeof ZBrandKitUpdateBody>;

/**
 * `POST …/brand-kits/{brandKitId}/image-uploads`: one kit image to sign an upload for. Raster images only (SVG
 * is never stored, it is not sanitized); the declared type must be the one the name's extension has, as
 * the storage route serves the type derived from the extension.
 */
export const ZBrandKitUploadBody = z
  .object({
    fileName: z.string().trim().min(1).max(BRAND_KIT_UPLOAD_FILE_NAME_MAX_LENGTH),
    fileType: z.string().trim().min(1).max(BRAND_KIT_UPLOAD_FILE_NAME_MAX_LENGTH),
  })
  .strict()
  .superRefine(({ fileName, fileType }, ctx) => {
    const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
    if (!(BRAND_KIT_IMAGE_EXTENSIONS as readonly string[]).includes(extension)) {
      ctx.addIssue({ code: "custom", path: ["fileName"], message: "Upload a PNG, JPEG, WebP or ICO image." });
      return;
    }
    const declared = fileType.toLowerCase().split(";")[0].trim();
    const expected = getMimeTypeForFileName(fileName);
    if (declared !== expected && !(extension === "ico" && declared === "image/vnd.microsoft.icon")) {
      ctx.addIssue({ code: "custom", path: ["fileType"], message: "The file type does not match its name." });
    }
  });

export type TBrandKitUploadBody = z.infer<typeof ZBrandKitUploadBody>;

/** `PUT /api/internal/organizations/{organizationId}/default-brand-kit`: the kit to make the default. */
export const ZOrganizationDefaultBrandKitBody = z.object({ brandKitId: ZId }).strict();

export type TOrganizationDefaultBrandKitBody = z.infer<typeof ZOrganizationDefaultBrandKitBody>;

export type TOrganizationDefaultBrandKitResource = { organizationId: string; defaultBrandKitId: string };

/**
 * `POST …/brand-kits/{brandKitId}/email-previews` and `…/test-emails`: the kit editor's unsaved draft, for
 * its Email tab (ENG-7914). The survey look the email follows (`styling`, `logo`) and the email style,
 * every field optional (unset follows the survey style), with the same bounds as a save. The footer is not
 * held to its visible-text limit, so the preview keeps showing while the owner shortens it; the save is.
 */
export const ZBrandKitEmailDraftBody = strictDeep(
  z.object({
    styling: ZWorkspaceStyling,
    logo: ZBrandKitLogoBody,
    email: ZBrandKitEmailFields,
  })
).superRefine((body, ctx) => checkStylingValues(body.styling, ["styling"], ctx));

export type TBrandKitEmailDraftBody = z.infer<typeof ZBrandKitEmailDraftBody>;
