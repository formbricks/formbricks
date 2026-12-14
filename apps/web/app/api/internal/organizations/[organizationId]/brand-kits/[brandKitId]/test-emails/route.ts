import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { sendBrandKitTestEmailOperation } from "../../lib/email-operations";
import { ZBrandKitEmailDraftBody, ZBrandKitParams } from "../../schemas";

/**
 * `POST /api/internal/organizations/{organizationId}/brand-kits/{brandKitId}/test-emails`: email the
 * signed-in user the kit's sample email in the editor's unsaved draft style. Only ever to their own address.
 * Owners and managers only.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitParams, body: ZBrandKitEmailDraftBody },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    sendBrandKitTestEmailOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      brandKitId: parsedInput.params.brandKitId,
      body: parsedInput.body,
      requestId,
      instance,
    }),
});
