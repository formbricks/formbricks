import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { requireV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemBadRequest, successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { whereDirectoryAttributeKey } from "@/modules/ee/contacts/lib/attribute-key-scope";
import { buildAttributeValuesQuery } from "@/modules/ee/contacts/lib/attribute-values-query";
import type { TV3ContactAttributeValuesQuery } from "./schemas";

type TListV3ContactAttributeValuesParams = {
  contactDirectoryId: string;
  query: TV3ContactAttributeValuesQuery;
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
};

/**
 * `GET /api/v3/contact-directories/{contactDirectoryId}/contacts/attribute-values`: one attribute's
 * distinct values in the directory. Read on any workspace linked to the directory.
 */
export async function listV3ContactAttributeValues({
  contactDirectoryId,
  query,
  authentication,
  requestId,
  instance,
}: TListV3ContactAttributeValuesParams): Promise<Response> {
  const log = logger.withContext({ requestId, contactDirectoryId });

  try {
    const access = await requireV3ContactDirectoryContents(
      authentication,
      contactDirectoryId,
      "read",
      requestId,
      instance
    );
    if (access instanceof Response) return access;

    // Resolved inside the authorized directory, so a key from another directory answers exactly like an
    // unknown one — and the value query below can only ever read this directory's rows. Keys are unique
    // per directory, so at most one row matches.
    const attributeKey = await prisma.contactAttributeKey.findFirst({
      where: whereDirectoryAttributeKey(access.contactDirectoryId, query.key),
      select: { id: true },
    });
    if (!attributeKey) {
      const invalidParams = [{ name: "key", reason: `Unknown attribute key "${query.key}".` }];
      log.warn({ statusCode: 400, invalidParams }, "Validation failed");
      return problemBadRequest(requestId, "Invalid query parameters", {
        invalid_params: invalidParams,
        instance,
      });
    }

    // One row past the limit says whether more values exist, without a count over the whole attribute.
    const rows = await prisma.$queryRaw<{ value: string }[]>(
      buildAttributeValuesQuery({
        attributeKeyId: attributeKey.id,
        search: query["filter[value][contains]"],
        limit: query.limit + 1,
      })
    );
    const truncated = rows.length > query.limit;

    return successResponse(
      rows.slice(0, query.limit).map((row) => ({ value: row.value })),
      { requestId, cache: "private, no-store", extensions: { meta: { limit: query.limit, truncated } } }
    );
  } catch (err) {
    return mapV3ThrownError(err, { log, requestId, instance, operation: "contact-attribute-values.list" });
  }
}
