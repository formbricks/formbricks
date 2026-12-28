import { TIntegrationNotionConfig, TIntegrationNotionDatabase } from "@formbricks/types/integration/notion";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { symmetricDecrypt } from "@/lib/crypto";
import { getIntegrationByType } from "../integration/service";
import { NotionApiError } from "./errors";

/** How long one Notion API request (headers and body) may take before it is abandoned. */
export const NOTION_REQUEST_TIMEOUT_MS = 15_000;

/**
 * Runs one Notion request under `NOTION_REQUEST_TIMEOUT_MS`, reading the body inside the same deadline.
 * A request that runs past it rejects with a `NotionApiError` coded `timeout`; any other failure is
 * passed through unchanged.
 */
const withNotionDeadline = async <T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> => {
  try {
    return await request(AbortSignal.timeout(NOTION_REQUEST_TIMEOUT_MS));
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new NotionApiError("timeout", { cause: error });
    }
    throw error;
  }
};

const fetchPages = async (config: TIntegrationNotionConfig) =>
  withNotionDeadline(async (signal) => {
    const res = await fetch("https://api.notion.com/v1/search", {
      headers: getHeaders(config),
      method: "POST",
      body: JSON.stringify({
        page_size: 100,
        filter: {
          value: "database",
          property: "object",
        },
      }),
      signal,
    });
    const body = (await res.json()) as { results?: TIntegrationNotionDatabase[] };
    return body.results;
  });

export const getNotionDatabases = async (
  workspaceId: string
): Promise<TIntegrationNotionDatabase[] | undefined> => {
  let results: TIntegrationNotionDatabase[] | undefined = [];
  const notionIntegration = await getIntegrationByType(workspaceId, "notion");
  if (notionIntegration && notionIntegration.config?.key.bot_id) {
    results = await fetchPages(notionIntegration.config);
  }
  return results;
};

export const writeData = async (
  databaseId: string,
  properties: Record<string, unknown>,
  config: TIntegrationNotionConfig
) => {
  const res = await withNotionDeadline((signal) =>
    fetch(`https://api.notion.com/v1/pages`, {
      headers: getHeaders(config),
      method: "POST",
      body: JSON.stringify({
        parent: {
          database_id: databaseId,
        },
        properties: properties,
      }),
      signal,
    })
  );
  // Status only: Notion's error body can echo the response values being written.
  if (!res.ok) throw new Error(`Notion rejected the page with status ${res.status}`);
};

const getHeaders = (config: TIntegrationNotionConfig) => {
  const decryptedToken = symmetricDecrypt(config.key.access_token, ENCRYPTION_KEY);
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    Authorization: `Bearer ${decryptedToken}`,
    "Notion-Version": "2022-06-28",
  };
};
