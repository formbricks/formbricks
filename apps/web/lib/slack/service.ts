import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { TIntegration, TIntegrationItem } from "@formbricks/types/integration";
import { TIntegrationSlackCredential } from "@formbricks/types/integration/slack";
import { isRecord } from "@formbricks/types/surveys/earlier-labels";
import { SLACK_MESSAGE_LIMIT, SLACK_SECTION_TEXT_LIMIT } from "../constants";
import { deleteIntegration, getIntegrationByType } from "../integration/service";
import { SlackApiError } from "./errors";

/** How long one Slack Web API request (headers and body) may take before it is abandoned. */
export const SLACK_REQUEST_TIMEOUT_MS = 10_000;
/** How long listing every channel may take, across all of its pages. */
export const SLACK_CHANNEL_LIST_TIMEOUT_MS = 30_000;

const isTimeout = (error: unknown): boolean => error instanceof Error && error.name === "TimeoutError";

/** A Slack Web API answer's JSON body; a request or answer that never got that far is a `SlackApiError`. */
const readSlackResponse = async (request: Promise<Response>): Promise<Record<string, unknown>> => {
  let response: Response;
  try {
    response = await request;
  } catch (error) {
    throw new SlackApiError(isTimeout(error) ? "timeout" : "network_error", { cause: error });
  }
  if (!response.ok) {
    throw new SlackApiError(`http_${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // The deadline also covers reading the body, so a stalled body is a timeout, not a bad answer.
    throw new SlackApiError(isTimeout(error) ? "timeout" : "invalid_response", { cause: error });
  }
  if (!isRecord(body)) {
    throw new SlackApiError("invalid_response");
  }
  return body;
};

export const fetchChannels = async (slackIntegration: TIntegration): Promise<TIntegrationItem[]> => {
  let channels: TIntegrationItem[] = [];
  // `nextCursor` is a pagination token returned by the Slack API. It indicates the presence of additional pages of data.
  // When `nextCursor` is not empty, it should be included in subsequent requests to fetch the next page of data.
  let nextCursor: string | undefined = undefined;
  // One deadline for the whole listing, so a workspace with many pages cannot keep the caller waiting
  // page after page; each page also gets its own.
  const listDeadline = AbortSignal.timeout(SLACK_CHANNEL_LIST_TIMEOUT_MS);

  do {
    const url = new URL("https://slack.com/api/users.conversations");
    url.searchParams.append("limit", "200");
    url.searchParams.append("types", "private_channel,public_channel");
    if (nextCursor) {
      url.searchParams.append("cursor", nextCursor);
    }

    const data = (await readSlackResponse(
      fetch(url.toString(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${slackIntegration.config.key.access_token}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        signal: AbortSignal.any([listDeadline, AbortSignal.timeout(SLACK_REQUEST_TIMEOUT_MS)]),
      })
    )) as {
      ok?: boolean;
      error?: string;
      channels?: { name: string; id: string }[];
      response_metadata?: { next_cursor?: string };
    };

    if (!data.ok) {
      if (data.error === "token_expired") {
        // Temporary fix to reset integration if token rotation is enabled
        await deleteIntegration(slackIntegration.id);
      }
      throw new SlackApiError(data.error ?? "unknown_error");
    }
    if (!Array.isArray(data.channels)) {
      throw new SlackApiError("invalid_response");
    }

    channels = channels.concat(data.channels.map((channel) => ({ name: channel.name, id: channel.id })));

    nextCursor = data.response_metadata?.next_cursor;
  } while (nextCursor);

  return channels;
};

export const getSlackChannels = async (workspaceId: string): Promise<TIntegrationItem[]> => {
  let channels: TIntegrationItem[] = [];
  try {
    const slackIntegration = await getIntegrationByType(workspaceId, "slack");
    if (slackIntegration && slackIntegration.config?.key) {
      channels = await fetchChannels(slackIntegration);
    }

    return channels;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError("Database operation failed");
    }
    // A `SlackApiError` is Slack's; anything else is ours and stays what it is.
    throw error;
  }
};

const SLACK_ENTITIES = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
]);

const formatSlackText = (text: string, limit: number): string => {
  let escaped = "";
  let truncateAt = 0;
  for (const character of text) {
    escaped += SLACK_ENTITIES.get(character) ?? character;
    if (escaped.length > limit) {
      return `${escaped.slice(0, truncateAt)}...`;
    }
    // Remember the last complete character or entity that leaves room for an ellipsis.
    if (escaped.length <= SLACK_MESSAGE_LIMIT) {
      truncateAt = escaped.length;
    }
  }
  return escaped;
};

export const writeDataToSlack = async (
  credentials: TIntegrationSlackCredential,
  channelId: string,
  responses: string[],
  elements: string[],
  surveyName: string | undefined
) => {
  try {
    const blockResponse = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `${formatSlackText(String(surveyName), SLACK_SECTION_TEXT_LIMIT - 1)}\n`,
        },
      },
      {
        type: "divider",
      },
    ];
    for (let i = 0; i < responses.length; i++) {
      const questionSection = {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${formatSlackText(elements[i], SLACK_SECTION_TEXT_LIMIT - 2)}*`,
        },
      };
      const responseSection = {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `${formatSlackText(responses[i], SLACK_MESSAGE_LIMIT)}\n`,
        },
      };
      blockResponse.push(questionSection, responseSection);
    }

    const response = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      signal: AbortSignal.timeout(SLACK_REQUEST_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${credentials.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        channel: channelId,
        blocks: blockResponse,
      }),
    });

    if (!response.ok) {
      throw new Error("Network response was not ok");
    }

    const data = (await response.json()) as { ok: true } | { ok: false; error: string };

    if (!data.ok) {
      throw new Error(data.error);
    }
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError("Database operation failed");
    }
    throw error;
  }
};
