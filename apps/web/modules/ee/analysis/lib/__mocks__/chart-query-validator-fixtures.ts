export const SOURCE = "FeedbackRecords.sourceName";

export const condition = (member = SOURCE, operator = "equals", values: string[] | undefined = ["web"]) => ({
  member,
  operator,
  ...(values ? { values } : {}),
});
