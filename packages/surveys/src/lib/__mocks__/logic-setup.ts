import { vi } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { type TResponseData, type TResponseVariables } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { type TSurveyVariable } from "@formbricks/types/surveys/types";

// Mock the imported function
vi.mock("@/lib/i18n", () => ({
  getLocalizedValue: vi.fn((value, language) => {
    if (typeof value === "object") {
      return value[language] || value["default"] || "";
    }
    return value;
  }),
}));
// Mock data for reuse across tests
const mockVariables: TSurveyVariable[] = [
  { id: "var1", name: "Variable 1", type: "text", value: "string value" },
  { id: "var2", name: "Variable 2", type: "number", value: 50 },
  { id: "var3", name: "Variable 3", type: "text", value: "another string" },
];

export const mockSurvey: TJsWorkspaceStateSurvey = {
  id: "survey1",
  name: "Survey 1",
  questions: [], // Deprecated - using blocks instead
  blocks: [
    {
      id: "block1",
      name: "Block 1",
      elements: [
        {
          id: "q1",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "Question 1" },
          subheader: { default: "Enter some text" },
          required: true,
          inputType: "text",
          charLimit: { enabled: false },
        },
        {
          id: "q2",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "Question 2" },
          subheader: { default: "Enter a number" },
          required: true,
          inputType: "number",
          charLimit: { enabled: false },
        },
        {
          id: "q3",
          type: TSurveyElementTypeEnum.MultipleChoiceSingle,
          headline: { default: "Question 3" },
          subheader: { default: "Select one option" },
          required: true,
          choices: [
            { id: "opt1", label: { default: "Option 1", es: "Opción 1" } },
            { id: "opt2", label: { default: "Option 2", es: "Opción 2" } },
            { id: "other", label: { default: "Other", es: "Otro" } },
          ],
        },
        {
          id: "q4",
          type: TSurveyElementTypeEnum.MultipleChoiceMulti,
          headline: { default: "Question 4" },
          subheader: { default: "Select multiple options" },
          required: true,
          choices: [
            { id: "opt1", label: { default: "Option 1", es: "Opción 1" } },
            { id: "opt2", label: { default: "Option 2", es: "Opción 2" } },
            { id: "opt3", label: { default: "Option 3", es: "Opción 3" } },
          ],
        },
        {
          id: "q5",
          type: TSurveyElementTypeEnum.Date,
          headline: { default: "Question 5" },
          subheader: { default: "Select a date" },
          required: true,
          format: "d-M-y",
        },
        {
          id: "q6",
          type: TSurveyElementTypeEnum.FileUpload,
          headline: { default: "Question 6" },
          subheader: { default: "Upload a file" },
          required: true,
          allowMultipleFiles: true,
        },
        {
          id: "q7",
          type: TSurveyElementTypeEnum.PictureSelection,
          headline: { default: "Question 7" },
          subheader: { default: "Select pictures" },
          required: true,
          allowMulti: true,
          choices: [
            { id: "pic1", imageUrl: "url1" },
            { id: "pic2", imageUrl: "url2" },
          ],
        },
        {
          id: "q8",
          type: TSurveyElementTypeEnum.Matrix,
          headline: { default: "Question 8" },
          subheader: { default: "Matrix question" },
          required: true,
          rows: [
            { id: "row1", label: { default: "Row 1", es: "Fila 1" } },
            { id: "row2", label: { default: "Row 2", es: "Fila 2" } },
          ],
          columns: [
            { id: "col1", label: { default: "Column 1", es: "Columna 1" } },
            { id: "col2", label: { default: "Column 2", es: "Columna 2" } },
          ],
          shuffleOption: "none",
        },
      ],
    },
  ],
  variables: mockVariables,
  hiddenFields: {
    enabled: true,
    fieldIds: ["fieldId1"],
  },
  // ENG-2412: the rows are the only thing the resolver reads now, and a survey reaching the
  // renderer always carries them inlined from the payload. A fixture with the legacy columns
  // alone describes a survey nothing would resolve fields for.
  embeddedFields: embeddedFieldsFromLegacyInput({
    variables: mockVariables,
    hiddenFields: { enabled: true, fieldIds: ["fieldId1"] },
  }),
  autoClose: null,
  type: "link",
  delay: 0,
  displayLimit: 0,
  displayOption: "displayMultiple",
  displayPercentage: 0,
  recaptcha: { enabled: false, threshold: 0.5 },
  isBackButtonHidden: false,
  isAutoProgressingEnabled: false,
  segment: null,
  welcomeCard: {
    enabled: true,
    showResponseCount: true,
    timeToFinish: true,
  },
  triggers: [],
  styling: null,
  status: "inProgress",
  showLanguageSwitch: false,
  languages: [],
  endings: [],
  workspaceOverwrites: null,
  recontactDays: null,
};
// Test data for different question types and operators
export const mockData: TResponseData = {
  q1: "test answer",
  q2: "42",
  q3: "Option 1", // MultipleChoiceSingle
  q4: ["Option 1", "Option 2"], // MultipleChoiceMulti
  q5: "2023-01-01", // Date
  q6: "file-url.pdf", // FileUpload
  q7: ["pic1", "pic2"], // PictureSelection
  q8: { "Row 1": "Column 1", "Row 2": "Column 2" }, // Matrix
  fieldId1: "hidden value",
  emptyField: "",
  skippedUpload: "skipped",
};

export const mockVariablesData: TResponseVariables = {
  var1: "string value",
  var2: 123,
  var3: "2023-05-05",
};
export const STORAGE_KEY = "var1";

export const buildSurvey = (
  variables: TSurveyVariable[],
  embeddedFields?: TJsWorkspaceStateSurvey["embeddedFields"]
): TJsWorkspaceStateSurvey => ({
  id: "survey1",
  name: "Survey 1",
  questions: [],
  blocks: [{ id: "block1", name: "Block 1", elements: [] }],
  variables,
  embeddedFields,
  hiddenFields: { enabled: true, fieldIds: ["plan"] },
  autoClose: null,
  type: "link",
  delay: 0,
  displayLimit: 0,
  displayOption: "displayMultiple",
  displayPercentage: 0,
  recaptcha: { enabled: false, threshold: 0.5 },
  isBackButtonHidden: false,
  isAutoProgressingEnabled: false,
  segment: null,
  welcomeCard: { enabled: false, showResponseCount: false, timeToFinish: false },
  triggers: [],
  styling: null,
  status: "inProgress",
  showLanguageSwitch: false,
  languages: [],
  endings: [],
  workspaceOverwrites: null,
  recontactDays: null,
});
