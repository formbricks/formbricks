import { describe, expect, test } from "vitest";
import { type TSurveyInviteGateInvite, type TSurveyInviteGateSurvey, decideSurveyInviteAccess } from "./gate";

/**
 * The invite gate (spec 5.1, "One function decides", ADR 0093): the page, the open call and both response
 * calls ask it what an invite link may do right now, so they can't disagree. The first match decides.
 */

const NOW = new Date("2026-12-04T12:00:00.000Z");
const PAST = new Date("2026-12-01T00:00:00.000Z");
const FUTURE = new Date("2026-12-31T00:00:00.000Z");

const invite = (overrides: Partial<TSurveyInviteGateInvite> = {}): TSurveyInviteGateInvite => ({
  id: "invite0000000000000001",
  surveyId: "survey0000000000000001",
  workspaceId: "workspace00000000000001",
  expiresAt: null,
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  response: null,
  ...overrides,
});

const survey = (overrides: Partial<TSurveyInviteGateSurvey> = {}): TSurveyInviteGateSurvey => ({
  id: "survey0000000000000001",
  workspaceId: "workspace00000000000001",
  type: "link",
  status: "inProgress",
  archivedAt: null,
  ...overrides,
});

const open = (
  i: TSurveyInviteGateInvite | null,
  s: TSurveyInviteGateSurvey | null = survey(),
  link: { status: "draft" | "active" | "paused" | "archived" } | null = { status: "active" }
) => decideSurveyInviteAccess({ intent: "open", invite: i, survey: s, link, now: NOW });

describe("what a link shows: the order of checks", () => {
  test("1. an unknown or malformed token is invalid, whatever else is true", () => {
    expect(open(null)).toEqual({ decision: "invalid" });
  });

  test("2. a draft, archived or app survey is not found, also for a dead invite", () => {
    const revoked = invite({ revokedAt: PAST });
    expect(open(revoked, survey({ status: "draft" }))).toEqual({ decision: "survey_unavailable" });
    expect(open(invite(), survey({ archivedAt: PAST }))).toEqual({ decision: "survey_unavailable" });
    expect(open(invite(), survey({ type: "app" }))).toEqual({ decision: "survey_unavailable" });
  });

  test("3. a completed, revoked or expired invite shows its own screen, before a closed survey's", () => {
    const closed = survey({ status: "completed" });
    expect(open(invite({ completedAt: PAST, revokedAt: PAST }), closed)).toEqual({
      decision: "invite_closed",
      status: "completed",
    });
    expect(open(invite({ revokedAt: PAST, expiresAt: PAST }), closed)).toEqual({
      decision: "invite_closed",
      status: "revoked",
    });
    expect(open(invite({ expiresAt: PAST }), closed)).toEqual({
      decision: "invite_closed",
      status: "expired",
    });
  });

  test("3. a finished response with an empty completedAt reads as completed, and asks for the timestamp", () => {
    expect(open(invite({ response: { id: "r1", finished: true } }))).toEqual({
      decision: "invite_closed",
      status: "completed",
      repairCompletedAt: true,
    });
  });

  test("5. a draft, paused or archived Link shows the paused screen, scheduled while a draft (ADR 0108)", () => {
    expect(open(invite(), survey(), { status: "paused" })).toEqual({
      decision: "link_inactive",
      isScheduled: false,
    });
    expect(open(invite(), survey(), { status: "archived" })).toEqual({
      decision: "link_inactive",
      isScheduled: false,
    });
    expect(open(invite(), survey(), { status: "draft" })).toEqual({
      decision: "link_inactive",
      isScheduled: true,
    });
    // An invite made before distributions has no Link of its own: nothing stops it here.
    expect(open(invite(), survey(), null)).toEqual({ decision: "allow" });
  });

  test("5. a closed invite and a closed survey show their own screens before a paused Link's", () => {
    const paused = { status: "paused" } as const;
    expect(open(invite({ revokedAt: PAST }), survey(), paused)).toEqual({
      decision: "invite_closed",
      status: "revoked",
    });
    expect(open(invite(), survey({ status: "paused" }), paused)).toEqual({ decision: "survey_closed" });
  });

  test("4. a paused, scheduled or closed survey shows its own screen", () => {
    expect(open(invite(), survey({ status: "paused" }))).toEqual({ decision: "survey_closed" });
    expect(open(invite({ startedAt: PAST }), survey({ status: "completed" }))).toEqual({
      decision: "survey_closed",
    });
  });

  test("5. otherwise the survey opens, also when the expiry is later or the invite was started", () => {
    expect(open(invite({ expiresAt: FUTURE }))).toEqual({ decision: "allow" });
    expect(
      open(invite({ openedAt: PAST, startedAt: PAST, response: { id: "r1", finished: false } }))
    ).toEqual({
      decision: "allow",
    });
  });

  test("an invite is expired from the instant of its expiry on", () => {
    expect(open(invite({ expiresAt: NOW }))).toEqual({ decision: "invite_closed", status: "expired" });
  });
});

const create = (
  i: TSurveyInviteGateInvite | null,
  call: Partial<{ surveyId: string; workspaceId: string; carriesIdentity: boolean }> = {},
  s: TSurveyInviteGateSurvey | null = survey()
) =>
  decideSurveyInviteAccess({
    intent: "create",
    invite: i,
    survey: s,
    now: NOW,
    call: {
      surveyId: "survey0000000000000001",
      workspaceId: "workspace00000000000001",
      carriesIdentity: false,
      ...call,
    },
  });

describe("refusals on the create call", () => {
  test("a token with a contact, a userId or a single-use ID is a bad request, before the token is looked at", () => {
    expect(create(null, { carriesIdentity: true })).toEqual({
      decision: "bad_request",
      reason: "identity_with_token",
    });
  });

  test("a token that matches no invite is invalid", () => {
    expect(create(null)).toEqual({ decision: "invalid" });
  });

  test("an invite of another survey or workspace than the call names is a bad request", () => {
    expect(create(invite(), { surveyId: "othersurvey000000000001" })).toEqual({
      decision: "bad_request",
      reason: "other_survey",
    });
    expect(create(invite(), { workspaceId: "otherworkspace0000000001" })).toEqual({
      decision: "bad_request",
      reason: "other_survey",
    });
  });

  test("an expired, revoked or completed invite takes no new response", () => {
    expect(create(invite({ expiresAt: PAST }))).toEqual({ decision: "invite_closed", status: "expired" });
    expect(create(invite({ revokedAt: PAST }))).toEqual({ decision: "invite_closed", status: "revoked" });
    expect(create(invite({ response: { id: "r1", finished: true } }))).toEqual({
      decision: "invite_closed",
      status: "completed",
      repairCompletedAt: true,
    });
  });

  test("a create for an unfinished response continues it, also after the expiry passed", () => {
    const started = { startedAt: PAST, response: { id: "r1", finished: false } };
    expect(create(invite(started))).toEqual({ decision: "allow", continuesResponseId: "r1" });
    expect(create(invite({ ...started, expiresAt: PAST }))).toEqual({
      decision: "allow",
      continuesResponseId: "r1",
    });
    expect(create(invite({ ...started, revokedAt: PAST }))).toEqual({
      decision: "invite_closed",
      status: "revoked",
    });
  });

  test("a closed survey takes no response through an invite either", () => {
    expect(create(invite(), {}, survey({ status: "paused" }))).toEqual({ decision: "survey_closed" });
  });

  test("a live invite on a running survey may create", () => {
    expect(create(invite())).toEqual({ decision: "allow" });
  });
});

const update = (
  i: TSurveyInviteGateInvite | null,
  response: { surveyId?: string; inviteId: string | null },
  hasToken = true
) =>
  decideSurveyInviteAccess({
    intent: "update",
    invite: i,
    survey: survey(),
    now: NOW,
    hasToken,
    call: {
      workspaceId: "workspace00000000000001",
      response: { surveyId: "survey0000000000000001", ...response },
    },
  });

describe("refusals on the update call", () => {
  test("an invite's response without the token is forbidden", () => {
    expect(update(null, { inviteId: "invite0000000000000001" }, false)).toEqual({
      decision: "forbidden",
      reason: "token_required",
    });
  });

  test("another invite's token is forbidden, also on a response of no invite", () => {
    expect(update(invite({ id: "otherinvite000000000001" }), { inviteId: "invite0000000000000001" })).toEqual(
      {
        decision: "forbidden",
        reason: "token_required",
      }
    );
    expect(update(invite(), { inviteId: null })).toEqual({ decision: "forbidden", reason: "token_required" });
  });

  test("an unknown token is invalid, and an invite of another survey is a bad request", () => {
    expect(update(null, { inviteId: "invite0000000000000001" })).toEqual({ decision: "invalid" });
    expect(
      update(invite(), { inviteId: "invite0000000000000001", surveyId: "othersurvey000000000001" })
    ).toEqual({ decision: "bad_request", reason: "other_survey" });
  });

  test("a revoked invite refuses the save; an expired one doesn't", () => {
    const own = { inviteId: "invite0000000000000001" };
    expect(update(invite({ revokedAt: PAST, startedAt: PAST }), own)).toEqual({
      decision: "invite_closed",
      status: "revoked",
    });
    expect(update(invite({ expiresAt: PAST, startedAt: PAST }), own)).toEqual({ decision: "allow" });
  });

  test("a completed invite's response is refused like any finished response", () => {
    expect(update(invite({ completedAt: PAST }), { inviteId: "invite0000000000000001" })).toEqual({
      decision: "response_finished",
    });
  });
});
