import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { InvalidInputError } from "@formbricks/types/errors";
import { requireV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemBadRequest, successListResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { whereAttributeKeysOfDirectory } from "@/modules/ee/contacts/lib/attribute-key-scope";
import { selectContactAttributeKey } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { serializeV3ContactAttributeKey } from "../serializers";
import { listContactAttributeKeysPage } from "./list";
import { parseV3ContactAttributeKeysListQuery } from "./parse-v3-contact-attribute-keys-list-query";

type TListV3ContactAttributeKeysParams = {
  contactDirectoryId: string;
  searchParams: URLSearchParams;
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
};

/**
 * `GET /api/v3/contact-directories/{contactDirectoryId}/contact-attribute-keys`: the directory's keys,
 * searched, filtered, sorted and paged. Read on any workspace linked to the directory.
 */
export async function listV3ContactAttributeKeys({
  contactDirectoryId,
  searchParams,
  authentication,
  requestId,
  instance,
}: TListV3ContactAttributeKeysParams): Promise<Response> {
  const log = logger.withContext({ requestId, contactDirectoryId });

  try {
    const query = parseV3ContactAttributeKeysListQuery(searchParams);
    if (!query.ok) {
      log.warn({ statusCode: 400, invalidParams: query.invalid_params }, "Validation failed");
      return problemBadRequest(requestId, "Invalid query parameters", {
        invalid_params: query.invalid_params,
        instance,
      });
    }

    // Contact attribute keys belong to the enterprise Contacts feature: the gate checks the licence
    // after authorization, as the UI and management API do.
    const access = await requireV3ContactDirectoryContents(
      authentication,
      contactDirectoryId,
      "read",
      requestId,
      instance
    );
    if (access instanceof Response) return access;

    // A directory's keys are a bounded reference set, filtered and paged in memory (`list.ts`).
    const keys = await prisma.contactAttributeKey.findMany({
      where: whereAttributeKeysOfDirectory(access.contactDirectoryId),
      select: selectContactAttributeKey,
    });
    const { page, nextCursor, totalCount } = listContactAttributeKeysPage(
      keys,
      access.contactDirectoryId,
      query
    );

    return successListResponse(
      page.map(serializeV3ContactAttributeKey),
      { limit: query.limit, nextCursor, totalCount: query.includeTotalCount ? totalCount : null },
      { requestId, cache: "private, no-store" }
    );
  } catch (err) {
    if (err instanceof InvalidInputError) {
      log.warn({ statusCode: 400 }, "Invalid pagination cursor");
      return problemBadRequest(requestId, err.message, {
        invalid_params: [{ name: "cursor", reason: err.message }],
        instance,
      });
    }
    return mapV3ThrownError(err, { log, requestId, instance, operation: "contact-attribute-keys.list" });
  }
}
