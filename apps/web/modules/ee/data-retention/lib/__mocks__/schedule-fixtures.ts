import { type TRetentionSchedulePolicy, type TRetentionTargetState, addRetentionDays } from "../schedule";

export const day = (offset: number): Date => addRetentionDays(new Date("2030-01-01T00:00:00.000Z"), offset);

export const surveysPolicy: TRetentionSchedulePolicy = {
  entity: "surveys",
  enabledAt: day(-1000),
  warnDays: 30,
  periodDays: 365,
};

export const responsesPolicy: TRetentionSchedulePolicy = {
  entity: "responses",
  enabledAt: day(-1000),
  warnDays: 30,
  periodDays: 730,
};

export const membersPolicy: TRetentionSchedulePolicy = {
  entity: "members",
  enabledAt: day(-1000),
  warnDays: 60,
  periodDays: 365,
};

// A notice is claimed and delivered at the same moment unless a test says otherwise, and was computed
// for the default clock: a test that moves `clock` alone models activity since the notice.
export const target = (overrides: Partial<TRetentionTargetState> = {}): TRetentionTargetState => ({
  clock: day(0),
  noticeClaimedAt: overrides.noticeDeliveredAt ?? null,
  noticeDeliveredAt: null,
  noticeClockAt: day(0),
  archivedAt: null,
  heldUntil: null,
  ...overrides,
});
