// Element Type Enum (same as question types)
export enum TSurveyElementTypeEnum {
  FileUpload = "fileUpload",
  OpenText = "openText",
  MultipleChoiceSingle = "multipleChoiceSingle",
  MultipleChoiceMulti = "multipleChoiceMulti",
  NPS = "nps",
  CTA = "cta",
  Rating = "rating",
  Consent = "consent",
  PictureSelection = "pictureSelection",
  Cal = "cal",
  Date = "date",
  Matrix = "matrix",
  Address = "address",
  Ranking = "ranking",
  ContactInfo = "contactInfo",
  CSAT = "csat",
  CES = "ces",
  Signature = "signature",
  FormFields = "formFields",
}

const SURVEY_ELEMENT_TYPES: ReadonlySet<string> = new Set(Object.values(TSurveyElementTypeEnum));

/** Whether `value` names an element type, for a string read from outside the survey schema. */
export const isSurveyElementType = (value: string | undefined): value is TSurveyElementTypeEnum =>
  value !== undefined && SURVEY_ELEMENT_TYPES.has(value);
