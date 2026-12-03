import "server-only";
import { logger } from "@formbricks/logger";
import { InvalidInputError } from "@formbricks/types/errors";
import { assertV3ContactsEnabled } from "@/app/api/v3/lib/contacts-entitlement";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  buildKeysetPage,
  computeFilterFingerprint,
  decodeKeysetCursor,
} from "@/app/api/v3/lib/keyset-cursor";
import { requireV3ContactDirectoriesAccess } from "@/app/api/v3/lib/organization-access";
import {
  problemBadRequest,
  problemForbidden,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import {
  type TContactDirectoryPageCursor,
  getContactDirectory,
  getContactDirectoryOrganizationId,
  listContactDirectoriesPage,
} from "@/modules/ee/contacts/directories/lib/directory-service";
import type { TV3ContactDirectoryListQuery } from "./schemas";

/**
 * The v3 contact directory operations (ADR 0065). The REST routes and the MCP tools both call them, so
 * every outcome is a `Response`, never a throw.
 *
 * Order, for every operation: the Contact directories permission in the directory's organization, then
 * the Contacts licence, then the data. An unknown directory, one in an organization the caller can't
 * reach, and a refused permission all answer the same 403, so directory ids can't be probed. The
 * responses describe directories, never the contacts in them: those follow workspace permissions.
 */

export type TV3ContactDirectoryOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
};

const CONTACT_DIRECTORIES_CURSOR_KIND = "contactDirectories";
const CONTACT_DIRECTORIES_SORT = "createdAt";

/** Resolves a caller's cursor, or answers the 400 naming it. */
const readCursor = (
  raw: string | undefined,
  fp: string,
  { requestId, instance }: TV3ContactDirectoryOperationContext
): TContactDirectoryPageCursor | null | Response => {
  if (!raw) return null;
  try {
    const cursor = decodeKeysetCursor(raw, {
      kind: CONTACT_DIRECTORIES_CURSOR_KIND,
      sortBy: CONTACT_DIRECTORIES_SORT,
      fp,
    });
    return { createdAt: new Date(cursor.value), id: cursor.id };
  } catch (error) {
    const reason = error instanceof InvalidInputError ? error.message : "The cursor is invalid.";
    return problemBadRequest(requestId, "Invalid query parameters", {
      instance,
      invalid_params: [{ name: "cursor", reason }],
    });
  }
};

/**
 * `GET /api/v3/contact-directories?organizationId=` → 200 `{ data, meta: { limit, nextCursor } }`: the
 * organization's directories, archived ones included, oldest first.
 */
export async function listV3ContactDirectories({
  query,
  ...context
}: TV3ContactDirectoryOperationContext & { query: TV3ContactDirectoryListQuery }): Promise<Response> {
  const { authentication, requestId, instance } = context;
  const log = logger.withContext({ requestId, organizationId: query.organizationId });

  try {
    const access = await requireV3ContactDirectoriesAccess(
      authentication,
      query.organizationId,
      "read",
      requestId,
      instance
    );
    if (access instanceof Response) return access;

    const notEntitled = await assertV3ContactsEnabled(access.organizationId, requestId, instance);
    if (notEntitled) return notEntitled;

    const fp = computeFilterFingerprint({ organizationId: access.organizationId });
    const after = readCursor(query.cursor, fp, context);
    if (after instanceof Response) return after;

    const rows = await listContactDirectoriesPage({
      organizationId: access.organizationId,
      limit: query.limit,
      after,
    });
    const { page, nextCursor } = buildKeysetPage({
      rows,
      limit: query.limit,
      kind: CONTACT_DIRECTORIES_CURSOR_KIND,
      sortBy: CONTACT_DIRECTORIES_SORT,
      fp,
      sortValue: (directory) => new Date(directory.createdAt),
    });

    return successListResponse(page, { limit: query.limit, nextCursor }, { requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "contactDirectories.list" });
  }
}

/** `GET /api/v3/contact-directories/{contactDirectoryId}` → 200 `{ data }`. */
export async function getV3ContactDirectory({
  contactDirectoryId,
  ...context
}: TV3ContactDirectoryOperationContext & { contactDirectoryId: string }): Promise<Response> {
  const { authentication, requestId, instance } = context;
  const log = logger.withContext({ requestId, contactDirectoryId });
  const forbidden = () => problemForbidden(requestId, undefined, instance);

  try {
    const organizationId = await getContactDirectoryOrganizationId(contactDirectoryId);
    if (!organizationId) {
      log.warn({ statusCode: 403 }, "Contact directory not found");
      return forbidden();
    }

    const access = await requireV3ContactDirectoriesAccess(
      authentication,
      organizationId,
      "read",
      requestId,
      instance
    );
    if (access instanceof Response) return access;

    const notEntitled = await assertV3ContactsEnabled(organizationId, requestId, instance);
    if (notEntitled) return notEntitled;

    // A directory deleted with its organization since the lookup reads as never having existed.
    const directory = await getContactDirectory(organizationId, contactDirectoryId);
    if (!directory) return forbidden();

    return successResponse(directory, { requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "contactDirectories.get" });
  }
}
