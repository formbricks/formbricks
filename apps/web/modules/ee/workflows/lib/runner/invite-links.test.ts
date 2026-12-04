import { describe, expect, test, vi } from "vitest";
import {
  collectRunInviteTokens,
  maskInviteTokens,
  putBackInviteTokens,
  restoreInviteLinks,
} from "./invite-links";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/constants", () => ({ ENCRYPTION_KEY: "a".repeat(64) }));

const TOKEN_A = "Ab3dE5gH7jK9mN1pQ3sT5v";
const TOKEN_B = "Zy8xW6vU4tS2rQ0pO8nM6l";
const LINK_A = `https://surveys.example.com/i/${TOKEN_A}?lang=de`;

const context = {
  payload: { customer: "cus_8412" },
  steps: {
    invite: { link: LINK_A, inviteId: "inv_a", created: true },
    other: { link: `https://surveys.example.com/i/${TOKEN_B}`, inviteId: "inv_b", created: false },
    test: { link: "https://surveys.example.com/i/TEST-RUN?lang=de", created: true },
    call: { status: 200, body: { link: "not an invite" } },
  },
};

describe("collectRunInviteTokens", () => {
  test("finds the token of each Create invite link the run holds, never a Test run's placeholder", () => {
    expect(collectRunInviteTokens(context)).toEqual([
      { stepId: "invite", inviteId: "inv_a", token: TOKEN_A },
      { stepId: "other", inviteId: "inv_b", token: TOKEN_B },
    ]);
  });
});

describe("maskInviteTokens", () => {
  const invites = collectRunInviteTokens(context);

  test("masks the token wherever a request holds the link: URL, query, header and JSON body", () => {
    const request = {
      method: "POST",
      url: `https://crm.example.com/notes/${encodeURIComponent(LINK_A)}?link=${encodeURIComponent(LINK_A)}`,
      headers: [
        { name: "X-Invite", value: LINK_A },
        { name: "Authorization", value: "••••••" },
      ],
      body: JSON.stringify({ link: LINK_A, second: `https://surveys.example.com/i/${TOKEN_B}` }),
    };

    const { value, maskedInviteIds } = maskInviteTokens({ mode: "dont_wait", request }, invites);

    expect(JSON.stringify(value)).not.toContain(TOKEN_A);
    expect(JSON.stringify(value)).not.toContain(TOKEN_B);
    expect(value.request.headers[0].value).toBe("https://surveys.example.com/i/••••••?lang=de");
    expect(JSON.parse(value.request.body)).toEqual({
      link: "https://surveys.example.com/i/••••••?lang=de",
      second: "https://surveys.example.com/i/••••••",
    });
    expect(maskedInviteIds).toEqual(["inv_a", "inv_a", "inv_a", "inv_a", "inv_b"]);
  });

  test("masks a response that echoes the link, and an error that names it", () => {
    const { value } = maskInviteTokens(
      { status: 201, body: { received: LINK_A }, error: `Rejected ${LINK_A}` },
      invites
    );
    expect(value).toEqual({
      status: 201,
      body: { received: "https://surveys.example.com/i/••••••?lang=de" },
      error: "Rejected https://surveys.example.com/i/••••••?lang=de",
    });
  });

  test("leaves a record without a token as it is", () => {
    const record = { url: "https://crm.example.com", body: "{}" };
    expect(maskInviteTokens(record, invites)).toEqual({ value: record, maskedInviteIds: [] });
  });
});

describe("putBackInviteTokens", () => {
  test("puts each token back in the order it was masked, leaving secret header masks alone", () => {
    const invites = collectRunInviteTokens(context);
    const request = {
      url: `https://crm.example.com/?a=${TOKEN_B}`,
      headers: [
        { name: "Authorization", value: "••••••" },
        { name: "X-Invite", value: LINK_A },
      ],
      body: JSON.stringify({ link: LINK_A }),
    };
    const { value, maskedInviteIds } = maskInviteTokens(request, invites);
    const tokens = maskedInviteIds.map((id) => (id === "inv_a" ? TOKEN_A : TOKEN_B));

    expect(putBackInviteTokens(value, tokens)).toEqual(request);
  });

  test("refuses when the masks and the tokens don't match", () => {
    expect(putBackInviteTokens({ url: "https://x/i/••••••" }, [])).toBeNull();
    expect(putBackInviteTokens({ url: "https://x/i/••••••" }, [TOKEN_A, TOKEN_B])).toBeNull();
  });
});

describe("restoreInviteLinks", () => {
  const resumed = () => ({
    steps: {
      invite: {
        inviteId: "inv_a",
        created: true,
        maskedLink: "https://surveys.example.com/i/••••••?lang=de",
      },
    },
  });

  test("rebuilds a link a later step inserts from the invite's token and the kept link parameters", async () => {
    const run = resumed();
    const readTokens = vi.fn().mockResolvedValue(new Map([["inv_a", TOKEN_A]]));

    const missing = await restoreInviteLinks(
      { body: "#recall:steps.invite.link/fallback:#" },
      run,
      readTokens
    );

    expect(missing).toEqual([]);
    expect(readTokens).toHaveBeenCalledWith(["inv_a"]);
    expect((run.steps.invite as Record<string, unknown>).link).toBe(LINK_A);
  });

  test("names the step whose invite was deleted, and reads nothing for a step that doesn't use the link", async () => {
    const readTokens = vi.fn().mockResolvedValue(new Map());
    expect(
      await restoreInviteLinks({ url: "#recall:steps.invite.link/fallback:#" }, resumed(), readTokens)
    ).toEqual(["invite"]);

    readTokens.mockClear();
    expect(
      await restoreInviteLinks({ url: "#recall:steps.invite.inviteId/fallback:#" }, resumed(), readTokens)
    ).toEqual([]);
    expect(readTokens).not.toHaveBeenCalled();
  });
});
