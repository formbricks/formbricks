export const requireWorkspaceId = (user: { workspaceId?: string | null }): string => {
  if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
  return user.workspaceId;
};

/** The browser's local day as the survey stores a date answer or condition: `YYYY-MM-DD`. */
export const localIsoDate = (date: Date): string =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
