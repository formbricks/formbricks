import "server-only";
import { createHmac } from "node:crypto";
import { ENCRYPTION_KEY } from "@/lib/constants";

/**
 * What a table's rows are told apart by. A response's own id may be an order or ticket number from an
 * import, which no editor chose to show and a Dashboard Viewer must not read, so it leaves the server only
 * as a keyed hash: the same for the same response on every page.
 */
export const toRowId = (datasetId: string, responseId: string): string =>
  createHmac("sha256", ENCRYPTION_KEY)
    .update(JSON.stringify([datasetId, responseId]))
    .digest("base64url")
    .slice(0, 22);
