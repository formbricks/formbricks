import { getTextContent } from "@formbricks/types/surveys/validation";
import { test } from "../lib/fixtures";
import * as helper from "../utils/helper";

// Uploads in the editor and on the survey link are answered by this mock, so no test here needs the
// workspace's real file storage.
test.beforeEach(async ({ page }) => {
  await helper.mockStorageUploads(page);
});

export const requireWorkspaceId = (user: { workspaceId?: string | null }): string => {
  if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
  return user.workspaceId;
};

/** A stored rich-text value without its markup, as the respondent reads it. */
export const plain = (value: unknown): string => (typeof value === "string" ? getTextContent(value) : "");

export type TStoredI18n = Record<string, string>;
type TStoredElement = Record<string, unknown> & { id: string; type: string; headline: TStoredI18n };
export type TStoredBlock = {
  id: string;
  name: string;
  elements: TStoredElement[];
  logic?: TStoredLogic[];
  buttonLabel?: TStoredI18n;
};
type TStoredLogic = { conditions: TStoredGroup; actions: Record<string, unknown>[] };
export type TStoredCondition = {
  operator: string;
  leftOperand: { type: string; value: string };
  rightOperand?: { type: string; value: string | number | string[] };
};
export type TStoredGroup = { connector: string; conditions: (TStoredCondition | TStoredGroup)[] };

/** The browser's local day as the survey stores a date answer or condition: `YYYY-MM-DD`. */
export const localIsoDate = (date: Date): string =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
