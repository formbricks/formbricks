import { describe, expect, test, vi } from "vitest";
import type { TSurveyInviteRecord } from "@/modules/survey-invites/lib/service";
import { toV3SurveyInviteResource } from "./serializers";

vi.mock("server-only", () => ({}));
// The link is the token decrypted onto the public domain; its crypto has its own tests.
vi.mock("@/modules/survey-invites/lib/token", () => ({
  buildSurveyInviteLink: (tokenEncrypted: string) => `https://surveys.example.com/i/${tokenEncrypted}`,
}));

const NOW = new Date("2026-06-01T12:00:00.000Z");

const invite = (overrides: Partial<TSurveyInviteRecord> = {}): TSurveyInviteRecord => ({
  id: "clinvite00000000000000000",
  surveyId: "clsurvey0000000000000000a",
  tokenEncrypted: "encrypted-token",
  embeddedData: { plan: "pro" },
  contactId: null,
  externalReference: "crm-1",
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  source: "api",
  workflowId: null,
  createdAt: new Date("2026-05-01T08:00:00.000Z"),
  updatedAt: new Date("2026-05-02T08:00:00.000Z"),
  ...overrides,
});

describe("toV3SurveyInviteResource", () => {
  test("a caller who can write gets the link, with every timestamp as ISO text or null", () => {
    expect(
      toV3SurveyInviteResource(invite({ openedAt: new Date("2026-05-03T08:00:00.000Z") }), {
        withLink: true,
        now: NOW,
      })
    ).toEqual({
      id: "clinvite00000000000000000",
      surveyId: "clsurvey0000000000000000a",
      status: "opened",
      link: "https://surveys.example.com/i/encrypted-token",
      externalReference: "crm-1",
      embeddedData: { plan: "pro" },
      contactId: null,
      expiresAt: null,
      openedAt: "2026-05-03T08:00:00.000Z",
      startedAt: null,
      completedAt: null,
      revokedAt: null,
      source: "api",
      workflowId: null,
      createdAt: "2026-05-01T08:00:00.000Z",
      updatedAt: "2026-05-02T08:00:00.000Z",
    });
  });

  test("a caller who can only read gets link: null and every other field", () => {
    const resource = toV3SurveyInviteResource(invite(), { withLink: false, now: NOW });

    expect(resource.link).toBeNull();
    expect(resource).toMatchObject({ externalReference: "crm-1", embeddedData: { plan: "pro" } });
  });

  test("the status is read at the given time: an expiry already passed then reads as expired", () => {
    const expiresAt = new Date("2026-06-01T11:59:59.000Z");

    expect(toV3SurveyInviteResource(invite({ expiresAt }), { withLink: false, now: NOW })).toMatchObject({
      status: "expired",
      expiresAt: "2026-06-01T11:59:59.000Z",
    });
    expect(
      toV3SurveyInviteResource(invite({ expiresAt }), {
        withLink: false,
        now: new Date("2026-06-01T11:00:00Z"),
      }).status
    ).toBe("created");
  });
});
