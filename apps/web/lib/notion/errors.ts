/**
 * A Notion API request failed on Notion's side. `code` is `timeout` when Notion did not answer within
 * `NOTION_REQUEST_TIMEOUT_MS`, so a caller can tell a slow provider from a bug of ours.
 */
export class NotionApiError extends Error {
  readonly code: "timeout";

  constructor(code: "timeout", options?: ErrorOptions) {
    super(`Notion API error: ${code}`, options);
    this.name = "NotionApiError";
    this.code = code;
  }
}
