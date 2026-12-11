import "server-only";
import { THubFieldType } from "@formbricks/types/feedback-source";
import { TResponseDataValue } from "@formbricks/types/responses";
import { earlierTextsIn } from "@formbricks/types/surveys/earlier-labels";
import { TSurveyElement, TSurveyElementChoice } from "@formbricks/types/surveys/elements";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getLocalizedValue } from "@/lib/i18n/utils";
import type { FeedbackRecordCreateParams } from "@/modules/hub";
import { TRecordMetadata } from "./response-metadata";

export const getHeadlineFromElement = (element?: TSurveyElement): string => {
  if (!element?.headline) return "Untitled";
  const raw = getLocalizedValue(element.headline, "default");
  return getTextContent(raw) || "Untitled";
};

export const getChoiceLabel = (
  choice: { label: TSurveyElementChoice["label"] },
  language: string
): string => {
  return getTextContent(getLocalizedValue(choice.label, language));
};

export const findChoiceByLabel = <
  T extends { id: string; label: TSurveyElementChoice["label"]; earlierLabels?: Record<string, string[]> },
>(
  choices: T[],
  label: string,
  language: string
): T | undefined => {
  return (
    choices.find((choice) => getChoiceLabel(choice, language) === label) ??
    choices.find((choice) => earlierTextsIn(choice.earlierLabels, language).includes(label)) ??
    choices.find((choice) => earlierTextsIn(choice.earlierLabels, "default").includes(label))
  );
};

type THubValueFields = Partial<
  Pick<FeedbackRecordCreateParams, "value_text" | "value_number" | "value_boolean" | "value_date">
>;

const toHubTextField = (value: NonNullable<TResponseDataValue>): THubValueFields => {
  if (typeof value === "string") return { value_text: value };
  if (Array.isArray(value)) return { value_text: value.join(", ") };
  if (typeof value === "object") return { value_text: JSON.stringify(value) };
  return { value_text: String(value) };
};

const toHubNumberField = (value: NonNullable<TResponseDataValue>): THubValueFields => {
  if (typeof value === "number") return { value_number: value };
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    if (!Number.isNaN(parsed)) return { value_number: parsed };
  }
  return {};
};

const toHubBooleanField = (value: NonNullable<TResponseDataValue>): THubValueFields => {
  if (typeof value === "boolean") return { value_boolean: value };
  if (typeof value === "string") {
    return { value_boolean: value.toLowerCase() === "true" || value === "1" };
  }
  return {};
};

const toHubDateField = (value: NonNullable<TResponseDataValue>): THubValueFields => {
  if (typeof value === "string") {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return { value_date: date.toISOString() };
  }
  if (value instanceof Date) return { value_date: value.toISOString() };
  return {};
};

export const convertValueToHubFields = (
  value: TResponseDataValue,
  hubFieldType: THubFieldType
): THubValueFields => {
  if (value === undefined || value === null) {
    return {};
  }

  switch (hubFieldType) {
    case "number":
    case "rating":
    case "nps":
    case "csat":
    case "ces":
      return toHubNumberField(value);

    case "boolean":
      return toHubBooleanField(value);

    case "date":
      return toHubDateField(value);

    // "text", "categorical" and any other type store the value as text.
    default:
      return toHubTextField(value);
  }
};

export type BaseRecordFields = Pick<
  FeedbackRecordCreateParams,
  "collected_at" | "source_type" | "submission_id" | "tenant_id" | "source_id" | "source_name"
> & {
  language?: string;
  user_id?: string;
  metadata?: TRecordMetadata;
};
