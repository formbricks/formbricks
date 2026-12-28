import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TIntegrationSlackCredential } from "@formbricks/types/integration/slack";
import { hungFetch, shortenFetchDeadlines, stalledBodyFetch } from "@/lib/utils/fetch-deadline-test-utils";
import { SlackApiError } from "./errors";

const mocks = vi.hoisted(() => ({ getIntegrationByType: vi.fn(), deleteIntegration: vi.fn() }));

vi.mock("../integration/service", () => ({
  getIntegrationByType: mocks.getIntegrationByType,
  deleteIntegration: mocks.deleteIntegration,
}));

const { getSlackChannels, SLACK_CHANNEL_LIST_TIMEOUT_MS, SLACK_REQUEST_TIMEOUT_MS, writeDataToSlack } =
  await import("./service");

const slackIntegration = {
  id: "integration1",
  type: "slack",
  workspaceId: "ws1",
  config: { key: { access_token: "xoxb-token" }, data: [] },
};

const slackAnswers = (body: unknown, init: { status?: number } = {}) =>
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: init.status ?? 200 }))
  );

describe("getSlackChannels", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getIntegrationByType.mockResolvedValue(slackIntegration);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("lists the channels Slack returns", async () => {
    slackAnswers({ ok: true, channels: [{ id: "C1", name: "feedback", is_private: false }] });

    await expect(getSlackChannels("ws1")).resolves.toEqual([{ id: "C1", name: "feedback" }]);
  });

  test("rejects with Slack's own error code when Slack refuses", async () => {
    slackAnswers({ ok: false, error: "invalid_auth" });

    await expect(getSlackChannels("ws1")).rejects.toMatchObject({
      name: "SlackApiError",
      code: "invalid_auth",
    });
  });

  test("drops the integration when Slack reports its token expired", async () => {
    slackAnswers({ ok: false, error: "token_expired" });

    await expect(getSlackChannels("ws1")).rejects.toMatchObject({ code: "token_expired" });
    expect(mocks.deleteIntegration).toHaveBeenCalledWith("integration1");
  });

  test.each([
    ["an HTTP failure", () => slackAnswers({}, { status: 503 }), "http_503"],
    [
      "an unreachable Slack",
      () => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed"))),
      "network_error",
    ],
    [
      "an answer that isn't JSON",
      () => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>", { status: 200 }))),
      "invalid_response",
    ],
    ["an answer without channels", () => slackAnswers({ ok: true }), "invalid_response"],
    ["a JSON answer that is not an object", () => slackAnswers(null), "invalid_response"],
  ])("rejects with a SlackApiError for %s", async (_label, arrange, code) => {
    arrange();

    const error = await getSlackChannels("ws1").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SlackApiError);
    expect(error).toMatchObject({ code });
  });

  // Each case fires one deadline and leaves the other at its real value, so it shows that this
  // deadline alone reaches the request in flight.
  test.each([
    ["one page", SLACK_REQUEST_TIMEOUT_MS],
    ["the whole channel list", SLACK_CHANNEL_LIST_TIMEOUT_MS],
  ])(
    "rejects with a timeout SlackApiError when the deadline for %s passes",
    { timeout: 2_000 },
    async (_label, deadlineMs) => {
      shortenFetchDeadlines(deadlineMs);
      vi.stubGlobal("fetch", hungFetch());

      const error = await getSlackChannels("ws1").catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(SlackApiError);
      expect(error).toMatchObject({ code: "timeout" });
    }
  );

  test("rejects with a timeout SlackApiError when Slack's body stalls", { timeout: 2_000 }, async () => {
    shortenFetchDeadlines();
    vi.stubGlobal("fetch", stalledBodyFetch('{"ok":true,'));

    await expect(getSlackChannels("ws1")).rejects.toMatchObject({ name: "SlackApiError", code: "timeout" });
  });

  // An error of ours is not Slack's: wrapping it would answer a bug with a 502 instead of a 500.
  test("lets an error that isn't Slack's through unchanged", async () => {
    const bug = new TypeError("Cannot read properties of undefined");
    mocks.getIntegrationByType.mockRejectedValue(bug);

    await expect(getSlackChannels("ws1")).rejects.toBe(bug);
  });
});

describe("writeDataToSlack", () => {
  const credentials: TIntegrationSlackCredential = {
    ...slackIntegration.config.key,
    app_id: "A1",
    authed_user: { id: "U1" },
    token_type: "bot",
    bot_user_id: "B1",
    team: { id: "T1", name: "Test" },
  };
  const postedMessage = () =>
    JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string) as {
      blocks: { text?: { text: string } }[];
    };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("escapes Slack control characters and disables automatic parsing in every text block", async () => {
    slackAnswers({ ok: true });

    await writeDataToSlack(
      credentials,
      "C1",
      ["@channel @here <!channel> & <https://example.com|label>"],
      ["Why <A & B>?"],
      "Survey <A & B>"
    );

    expect(postedMessage().blocks).toEqual([
      { type: "section", text: { type: "mrkdwn", verbatim: true, text: "Survey &lt;A &amp; B&gt;\n" } },
      { type: "divider" },
      { type: "section", text: { type: "mrkdwn", verbatim: true, text: "*Why &lt;A &amp; B&gt;?*" } },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          verbatim: true,
          text: "@channel @here &lt;!channel&gt; &amp; &lt;https://example.com|label&gt;\n",
        },
      },
    ]);
  });

  test("truncates long answers between complete escape sequences within Slack's section limit", async () => {
    slackAnswers({ ok: true });

    // The prefix leaves four characters for the last five-character &amp; at the 2,995 cutoff.
    await writeDataToSlack(credentials, "C1", [`x${"&".repeat(600)}`], ["Question"], "Survey");

    const answer = postedMessage().blocks[3].text?.text;
    expect(answer).toBe(`x${"&amp;".repeat(598)}...\n`);
    expect(answer?.length).toBeLessThanOrEqual(3000);
  });

  test("keeps names that fit exactly after escaping and adding Slack formatting", async () => {
    slackAnswers({ ok: true });
    const name = "&".repeat(599);

    await writeDataToSlack(credentials, "C1", ["yes"], [`Why${name}`], `Poll${name}`);

    const { blocks } = postedMessage();
    expect(blocks[0].text?.text).toBe(`Poll${"&amp;".repeat(599)}\n`);
    expect(blocks[2].text?.text).toBe(`*Why${"&amp;".repeat(599)}*`);
  });

  // ENG-3765: the response pipeline posts here, one job at a time; a hung Slack must not hold it for minutes.
  test("gives up on a post Slack never answers", { timeout: 2_000 }, async () => {
    const deadline = shortenFetchDeadlines();
    vi.stubGlobal("fetch", hungFetch());

    await expect(writeDataToSlack(credentials, "C1", ["yes"], ["Question"], "Survey")).rejects.toMatchObject({
      name: "TimeoutError",
    });
    expect(deadline).toHaveBeenCalledWith(SLACK_REQUEST_TIMEOUT_MS);
  });
});
