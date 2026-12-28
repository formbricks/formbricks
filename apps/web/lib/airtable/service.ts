import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError } from "@formbricks/types/errors";
import { TIntegrationItem } from "@formbricks/types/integration";
import {
  TIntegrationAirtableConfigData,
  TIntegrationAirtableCredential,
  ZIntegrationAirtableBases,
  ZIntegrationAirtableCredential,
  ZIntegrationAirtableTables,
  ZIntegrationAirtableTablesWithFields,
  ZIntegrationAirtableTokenSchema,
} from "@formbricks/types/integration/airtable";
import { loggableError } from "@/lib/utils/loggable-error";
import { AIRTABLE_CLIENT_ID, AIRTABLE_MESSAGE_LIMIT } from "../constants";
import { matchLabelsToColumns } from "../integration/match-columns";
import { createOrUpdateIntegration, getIntegrationByType } from "../integration/service";
import { delay } from "../utils/promises";
import { truncateText } from "../utils/strings";

/**
 * How long one Airtable request (headers and body) may take before it is abandoned. Without it undici's
 * 300 s defaults apply, and a hung Airtable would hold the response pipeline worker for minutes.
 */
export const AIRTABLE_REQUEST_TIMEOUT_MS = 10_000;

export const getBases = async (key: string) => {
  const req = await fetch("https://api.airtable.com/v0/meta/bases", {
    signal: AbortSignal.timeout(AIRTABLE_REQUEST_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${key}`,
    },
  });

  if (!req.ok) {
    const body = await req.text().catch(() => "");
    throw new Error(`Airtable API error fetching bases: ${req.status} ${req.statusText} ${body}`);
  }

  const res: unknown = await req.json();
  return ZIntegrationAirtableBases.parse(res);
};

const tableFetcher = async (key: TIntegrationAirtableCredential, baseId: string) => {
  const req = await fetch(`https://api.airtable.com/v0/meta/bases/${baseId}/tables`, {
    signal: AbortSignal.timeout(AIRTABLE_REQUEST_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${key.access_token}`,
    },
  });

  if (!req.ok) {
    const body = await req.text().catch(() => "");
    throw new Error(`Airtable API error fetching tables: ${req.status} ${req.statusText} ${body}`);
  }

  // Unchecked until a caller parses it with the schema of the shape it needs.
  const res: unknown = await req.json();

  return res;
};

export const getTables = async (key: TIntegrationAirtableCredential, baseId: string) => {
  const res = await tableFetcher(key, baseId);
  return ZIntegrationAirtableTables.parse(res);
};

export const fetchAirtableAuthToken = async (formData: Record<string, string | undefined>) => {
  const formBody = Object.keys(formData)
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(formData[key]))}`)
    .join("&");

  const tokenReq = await fetch("https://airtable.com/oauth2/v1/token", {
    signal: AbortSignal.timeout(AIRTABLE_REQUEST_TIMEOUT_MS),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: formBody,
    method: "POST",
  });

  const tokenRes: unknown = await tokenReq.json();
  const parsedToken = ZIntegrationAirtableTokenSchema.safeParse(tokenRes);

  if (!parsedToken.success) {
    logger.error(parsedToken.error, "Error parsing airtable token");
    throw new Error(parsedToken.error.message);
  }
  const { access_token, refresh_token, expires_in } = parsedToken.data;
  const expiry_date = new Date();
  expiry_date.setSeconds(expiry_date.getSeconds() + expires_in);

  return {
    access_token,
    expiry_date: expiry_date.toISOString(),
    refresh_token,
  };
};

export const getAirtableToken = async (workspaceId: string) => {
  try {
    const airtableIntegration = await getIntegrationByType(workspaceId, "airtable");

    const { access_token, expiry_date, refresh_token } = ZIntegrationAirtableCredential.parse(
      airtableIntegration?.config.key
    );

    const expiryDate = new Date(expiry_date);
    const currentDate = new Date();

    if (currentDate >= expiryDate) {
      const client_id = AIRTABLE_CLIENT_ID;

      const newToken = await fetchAirtableAuthToken({
        grant_type: "refresh_token",
        refresh_token,
        client_id,
      });

      if (!newToken) {
        logger.error(
          // Not the integration itself: it carries the decrypted tokens (ENG-7311).
          { workspaceId, integrationId: airtableIntegration?.id },
          "Failed to fetch new Airtable token"
        );
        throw new Error("Failed to fetch new Airtable token");
      }

      await createOrUpdateIntegration(workspaceId, {
        type: "airtable",
        config: {
          data: airtableIntegration?.config?.data ?? [],
          email: airtableIntegration?.config?.email ?? "",
          key: newToken,
        },
      });

      return newToken.access_token;
    }

    return access_token;
  } catch (error) {
    logger.error(
      {
        workspaceId,
        error: loggableError(error),
      },
      "Failed to get Airtable token"
    );
    throw new Error("Failed to get Airtable token", { cause: error });
  }
};

export const getAirtableTables = async (workspaceId: string) => {
  let tables: TIntegrationItem[] = [];
  try {
    const token = await getAirtableToken(workspaceId);

    tables = (await getBases(token)).bases;

    return tables;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError("Database operation failed");
    }
    throw error;
  }
};

const addRecords = async (
  key: TIntegrationAirtableCredential,
  baseId: string,
  tableId: string,
  data: Record<string, string>
) => {
  const req = await fetch(`https://api.airtable.com/v0/${baseId}/${tableId}`, {
    signal: AbortSignal.timeout(AIRTABLE_REQUEST_TIMEOUT_MS),
    method: "POST",
    headers: {
      Authorization: `Bearer ${key.access_token}`,
      "Content-type": "application/json",
    },
    body: JSON.stringify({
      fields: data,
      typecast: true,
    }),
  });
  const res: unknown = await req.json();
  // Status only: Airtable's error body can echo the response values being written.
  if (!req.ok) throw new Error(`Airtable rejected the record with status ${req.status}`);

  return res;
};

const addField = async (
  key: TIntegrationAirtableCredential,
  baseId: string,
  tableId: string,
  data: Record<string, string>
) => {
  const req = await fetch(`https://api.airtable.com/v0/meta/bases/${baseId}/tables/${tableId}/fields`, {
    signal: AbortSignal.timeout(AIRTABLE_REQUEST_TIMEOUT_MS),
    method: "POST",
    headers: {
      Authorization: `Bearer ${key.access_token}`,
      "Content-type": "application/json",
    },
    body: JSON.stringify(data),
  });

  // Airtable answers a refused field with an `error` object; the caller only checks for it.
  const res = (await req.json()) as { error?: unknown } | null;
  return res;
};

const getExistingFields = async (key: TIntegrationAirtableCredential, baseId: string, tableId: string) => {
  const req = await tableFetcher(key, baseId);
  const tables = ZIntegrationAirtableTablesWithFields.parse(req).tables;
  const currentTable = tables.find((t) => t.id === tableId);

  if (!currentTable) {
    throw new Error(`Table with ID ${tableId} not found`);
  }

  return new Set(currentTable.fields.map((f) => f.name));
};

/**
 * ENG-3682: `legacyElements` holds each label as it read before block elements were separated by a
 * space, in the same order as `elements`; `matchLabelsToColumns` says how a table created before the fix
 * keeps filling its fields, and which new fields to create.
 */
export const writeData = async (
  key: TIntegrationAirtableCredential,
  configData: TIntegrationAirtableConfigData,
  responses: string[],
  elements: string[],
  legacyElements: string[] = elements
) => {
  if (responses.length !== elements.length || legacyElements.length !== elements.length) {
    throw new Error(
      `Array length mismatch: responses (${responses.length}), elements (${elements.length}) and legacy elements (${legacyElements.length}) must be equal`
    );
  }

  // 1) Pick each answer's field: an existing one, or a new one to create
  const existingFields = await getExistingFields(key, configData.baseId, configData.tableId);
  const existingFieldNames = [...existingFields];
  const choices = matchLabelsToColumns(existingFieldNames, elements, legacyElements);
  const fieldNames = choices.map((choice) =>
    "existing" in choice ? existingFieldNames[choice.existing] : choice.create
  );

  // 2) Build the record payload, and figure out which fields need creating
  const data: Record<string, string> = {};
  for (let i = 0; i < fieldNames.length; i++) {
    data[fieldNames[i]] =
      responses[i].length > AIRTABLE_MESSAGE_LIMIT
        ? truncateText(responses[i], AIRTABLE_MESSAGE_LIMIT)
        : responses[i];
  }
  const fieldsToCreate = [
    ...new Set(choices.flatMap((choice) => ("create" in choice ? [choice.create] : []))),
  ].filter((name) => !existingFields.has(name));

  // 3) Create any missing fields with throttling to respect Airtable's 5 req/sec per base limit
  if (fieldsToCreate.length > 0) {
    // Sequential processing with delays
    const DELAY_BETWEEN_REQUESTS = 250; // 250ms = 4 requests per second (staying under 5/sec limit)

    for (let i = 0; i < fieldsToCreate.length; i++) {
      const fieldName = fieldsToCreate[i];

      const createRes = await addField(key, configData.baseId, configData.tableId, {
        name: fieldName,
        type: "singleLineText",
      });

      if (createRes?.error) {
        throw new Error(`Failed to create field "${fieldName}": ${JSON.stringify(createRes)}`);
      }

      // Add delay between requests (except for the last one)
      if (i < fieldsToCreate.length - 1) {
        await delay(DELAY_BETWEEN_REQUESTS);
      }
    }

    // 4) Wait for the new fields to show up
    await waitForFieldsToExist(key, configData, fieldsToCreate);
  }

  // 5) Finally, add the records
  await addRecords(key, configData.baseId, configData.tableId, data);
};

async function waitForFieldsToExist(
  key: TIntegrationAirtableCredential,
  configData: TIntegrationAirtableConfigData,
  fieldNames: string[],
  maxRetries = 5,
  intervalMs = 2000
) {
  let existingFields: Set<string> = new Set(),
    missingFields: string[] = [];

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    existingFields = await getExistingFields(key, configData.baseId, configData.tableId);
    missingFields = fieldNames.filter((f) => !existingFields.has(f));

    if (missingFields.length === 0) {
      return;
    }

    if (attempt < maxRetries) {
      logger.error(
        `Attempt ${attempt}/${maxRetries}: ${missingFields.length} field(s) still missing [${missingFields.join(
          ", "
        )}], retrying in ${intervalMs / 1000}s…`
      );

      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }

  throw new Error(
    `Timed out waiting for ${missingFields.length} field(s) [${missingFields.join(
      ", "
    )}] to become available. Available fields: [${Array.from(existingFields).join(", ")}]`
  );
}
