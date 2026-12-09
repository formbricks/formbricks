import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { uploadBrandKitImageOperation } from "../../lib/operations";
import { ZBrandKitParams, ZBrandKitUploadBody } from "../../schemas";

/**
 * `POST /api/internal/organizations/{organizationId}/brand-kits/{brandKitId}/image-uploads`: a signed upload
 * for one of the kit's images, filed under the kit (Decision 4). Owners and managers only. Not `uploads/`:
 * `apps/web/.gitignore` ignores every directory of that name (local file storage).
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitParams, body: ZBrandKitUploadBody },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    uploadBrandKitImageOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      brandKitId: parsedInput.params.brandKitId,
      body: parsedInput.body,
      requestId,
      instance,
    }),
});
