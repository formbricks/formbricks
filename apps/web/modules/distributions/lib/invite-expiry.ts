/**
 * The dialogs pick an expiry by day. An invite then works until the end of that day in the creator's own
 * time, so "expires on the 31st" includes the 31st.
 */
export const getInviteExpiry = (day: Date | null): string | undefined => {
  if (!day) return undefined;
  const end = new Date(day);
  end.setHours(23, 59, 59, 999);
  return end.toISOString();
};

/** The day the picker shows for a stored expiry. */
export const getInviteExpiryDay = (expiresAt: string | null): Date | null => {
  if (!expiresAt) return null;
  const day = new Date(expiresAt);
  day.setHours(0, 0, 0, 0);
  return day;
};

/** The first day an expiry can fall on: today, which ends in the future. */
export const getFirstInviteExpiryDay = (): Date => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today;
};
