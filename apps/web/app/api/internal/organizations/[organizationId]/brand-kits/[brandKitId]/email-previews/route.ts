import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { previewBrandKitEmailOperation } from "../../lib/email-operations";
import { ZBrandKitEmailDraftBody, ZBrandKitParams } from "../../schemas";

/**
 * `POST /api/internal/organizations/{organizationId}/brand-kits/{brandKitId}/email-previews`: the kit
 * editor's sample email, rendered from its unsaved draft, for the Email tab's live preview. A POST because
 * the draft is the body; it changes nothing. Owners and managers only.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitParams, body: ZBrandKitEmailDraftBody },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    previewBrandKitEmailOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      brandKitId: parsedInput.params.brandKitId,
      body: parsedInput.body,
      requestId,
      instance,
    }),
});
