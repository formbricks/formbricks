import "server-only";
import type { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { forbidOnRefusal } from "@/app/api/internal/lib/refusal";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { getV3SessionUserId, requireSessionWorkspaceAccess } from "@/app/api/v3/lib/auth";
import { applyRateLimitOrRespond } from "@/app/api/v3/lib/operation-rate-limit";
import {
  noContentResponse,
  problemConflict,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import { capturePostHogEvent } from "@/lib/posthog";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import {
  ContactAttributeKeyInUseError,
  createContactAttributeKey,
  deleteContactAttributeKey,
  getContactAttributeKeyById,
  updateContactAttributeKey,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import { ensureContactsEnabled } from "@/modules/ee/contacts/lib/contacts-entitlement";
import type { TCreateContactAttributeKeyBody, TUpdateContactAttributeKeyBody } from "../schemas";
import { serializeContactAttributeKey } from "../serializers";

/**
 * Contact attribute keys, for the attributes page. Every write needs write access to the workspace the page
 * acts from (`workspace.write`), is charged to the workspace's state-mutation budget, and then needs the
 * Contacts licence (`ensureContactsEnabled`, the gate every contacts write shares), in the server actions'
 * order. Audited on the key, as the actions were.
 *
 * A key belongs to the workspace's contact directory, which other workspaces may share; its own
 * `workspaceId` only records where it was created (and is null for a directory's default keys). So the
 * workspace always comes from the request and the key must be in that workspace's directory.
 */

/**
 * Authorize a write in the workspace, charge its budget, then check the Contacts licence. The organization
 * goes into the audit entry once the workspace is authorized.
 */
async function requireContactsWrite(
  { authentication, requestId, instance, auditLog }: TRequestContext,
  workspaceId: string
): Promise<Response | { organizationId: string; workspaceId: string }> {
  const access = await requireSessionWorkspaceAccess(
    authentication,
    workspaceId,
    "readWrite",
    requestId,
    instance
  );
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;

  const limited = await applyRateLimitOrRespond(rateLimitConfigs.actions.stateMutation, access.workspaceId, {
    requestId,
    instance,
  });
  if (limited) return limited;

  // "Contacts are not enabled for this organization" where the licence or plan has no contacts.
  const notLicensed = await forbidOnRefusal(
    () => ensureContactsEnabled(access.organizationId),
    requestId,
    instance
  );
  if (notLicensed) return notLicensed;

  return access;
}

/** The key an update or a delete names, as the audit entry records it. */
type TExistingKey = NonNullable<Awaited<ReturnType<typeof getContactAttributeKeyById>>>;

/**
 * The service's refusals on a key: a default key, which can't be changed (403 with the reason, as the
 * caller was authorized), a key deleted meanwhile (the uniform 403), and (ENG-7746) a key segment filters
 * use, which can't be deleted (409 `contact_attribute_key_in_use`, the page toasting the reason).
 */
const mapKeyWriteError = (error: unknown, { requestId, instance }: TRequestContext): Response => {
  if (error instanceof ContactAttributeKeyInUseError) {
    return problemConflict(requestId, error.message, instance, {
      code: "contact_attribute_key_in_use",
      details: { ...error.use },
    });
  }
  if (error instanceof OperationNotAllowedError) return problemForbidden(requestId, error.message, instance);
  if (error instanceof ResourceNotFoundError) return problemForbidden(requestId, undefined, instance);
  throw error;
};

/**
 * `POST /api/internal/contact-attribute-keys`: add a custom key. A key the workspace already has is a 422
 * with the service's reason. Audited as `created`, with the key, and captured in PostHog as
 * `contact_attribute_key_created`.
 */
export async function createContactAttributeKeyOperation({
  body,
  ...context
}: TRequestContext & { body: TCreateContactAttributeKeyBody }): Promise<Response> {
  const { authentication, requestId, instance, auditLog } = context;
  const access = await requireContactsWrite(context, body.workspaceId);
  if (access instanceof Response) return access;
  const { organizationId, workspaceId } = access;

  let created: TContactAttributeKey;
  try {
    created = await createContactAttributeKey({
      workspaceId,
      key: body.key,
      name: body.name,
      description: body.description,
      dataType: body.dataType,
    });
  } catch (error) {
    // A workspace with no contact directory has nowhere to keep the key: 403 with the reason.
    if (error instanceof ContactDirectoryMissingError) {
      return problemForbidden(requestId, error.message, instance);
    }
    if (error instanceof InvalidInputError) {
      return problemUnprocessableContent(requestId, error.message, {
        instance,
        invalid_params: [{ name: "key", reason: error.message }],
      });
    }
    throw error;
  }

  if (auditLog) auditLog.newObject = created;

  capturePostHogEvent(
    getV3SessionUserId(authentication) ?? "",
    "contact_attribute_key_created",
    { organization_id: organizationId, workspace_id: workspaceId, key: body.key },
    { organizationId, workspaceId }
  );

  return successResponse(serializeContactAttributeKey(created), { requestId, status: 201 });
}

/**
 * Authorize the write in the workspace the caller names, with its licence, then find the key in that
 * workspace's contact directory. A key that doesn't exist, or is in another directory, answers the uniform
 * 403. The key goes into the audit entry as its old object before the write, as the server actions
 * recorded it.
 */
async function requireExistingKeyWrite(
  context: TRequestContext,
  contactAttributeKeyId: string,
  workspaceId: string
): Promise<Response | TExistingKey> {
  const { requestId, instance, auditLog } = context;
  const access = await requireContactsWrite(context, workspaceId);
  if (access instanceof Response) return access;

  const existing = await getContactAttributeKeyById(contactAttributeKeyId, workspaceId);
  if (!existing) return problemForbidden(requestId, undefined, instance);

  if (auditLog) auditLog.oldObject = existing;
  return existing;
}

/**
 * `PATCH /api/internal/contact-attribute-keys/{contactAttributeKeyId}`: change a custom key's label and
 * description. Audited as `updated`, from the key as it was to the key as saved.
 */
export async function updateContactAttributeKeyOperation({
  contactAttributeKeyId,
  workspaceId,
  body,
  ...context
}: TRequestContext & {
  contactAttributeKeyId: string;
  workspaceId: string;
  body: TUpdateContactAttributeKeyBody;
}): Promise<Response> {
  const { requestId, auditLog } = context;
  const existing = await requireExistingKeyWrite(context, contactAttributeKeyId, workspaceId);
  if (existing instanceof Response) return existing;

  let updated: TContactAttributeKey;
  try {
    updated = await updateContactAttributeKey(contactAttributeKeyId, workspaceId, {
      name: body.name,
      description: body.description,
    });
  } catch (error) {
    return mapKeyWriteError(error, context);
  }

  if (auditLog) auditLog.newObject = updated;
  return successResponse(serializeContactAttributeKey(updated), { requestId });
}

/**
 * `DELETE /api/internal/contact-attribute-keys/{contactAttributeKeyId}`: delete a custom key.
 * Audited as `deleted`, with the key as it was.
 */
export async function deleteContactAttributeKeyOperation({
  contactAttributeKeyId,
  workspaceId,
  ...context
}: TRequestContext & { contactAttributeKeyId: string; workspaceId: string }): Promise<Response> {
  const existing = await requireExistingKeyWrite(context, contactAttributeKeyId, workspaceId);
  if (existing instanceof Response) return existing;

  try {
    await deleteContactAttributeKey(contactAttributeKeyId, workspaceId);
  } catch (error) {
    return mapKeyWriteError(error, context);
  }

  return noContentResponse({ requestId: context.requestId });
}
