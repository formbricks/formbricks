import "./__mocks__/evaluator-setup";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type {
  TSurveyAddressElement,
  TSurveyContactInfoElement,
  TSurveyElement,
  TSurveyOpenTextElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import { validateElementResponse } from "./evaluator";

describe("validateElementResponse", () => {
  describe("ranking element with an Other option", () => {
    const buildRanking = (withOther: boolean, required = false): TSurveyElement =>
      ({
        id: "rank1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these" },
        required,
        choices: [
          { id: "opt1", label: { default: "Price" } },
          { id: "opt2", label: { default: "Speed" } },
          ...(withOther ? [{ id: "other", label: { default: "Other" } }] : []),
        ],
      }) as unknown as TSurveyRankingElement;

    test("rejects a ranked Other whose text is empty", () => {
      const result = validateElementResponse(buildRanking(true), ["Price", ""], "en");
      expect(result.valid).toBe(false);
      expect(result.errors).toHaveLength(1);
    });

    test("rejects a ranked Other whose text is whitespace only", () => {
      expect(validateElementResponse(buildRanking(true, true), ["  ", "Speed"], "en").valid).toBe(false);
    });

    test("accepts a ranked Other with text", () => {
      expect(validateElementResponse(buildRanking(true), ["Price", "Integrations"], "en").valid).toBe(true);
    });

    test("accepts a ranking that leaves Other unranked", () => {
      expect(validateElementResponse(buildRanking(true), ["Speed", "Price"], "en").valid).toBe(true);
    });

    test("ignores empty entries when the element has no Other option", () => {
      expect(validateElementResponse(buildRanking(false), ["Price", ""], "en").valid).toBe(true);
    });
  });

  describe("validation rules - AND logic", () => {
    test("should return valid when all rules pass", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        charLimit: 0,
        validation: {
          rules: [
            { id: "rule1", type: "minLength", params: { min: 5 } },
            { id: "rule2", type: "maxLength", params: { max: 10 } },
          ],
          logic: "and",
        },
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "hello", "en");
      expect(result.valid).toBe(true);
    });

    test("should return error when one rule fails", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        charLimit: 0,
        validation: {
          rules: [
            { id: "rule1", type: "minLength", params: { min: 10 } },
            { id: "rule2", type: "maxLength", params: { max: 20 } },
          ],
          logic: "and",
        },
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "hi", "en");
      expect(result.valid).toBe(false);
      expect(result.errors).toHaveLength(1);
    });

    test("should return multiple errors when multiple rules fail", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        charLimit: 0,
        validation: {
          rules: [
            { id: "rule1", type: "minLength", params: { min: 10 } },
            { id: "rule2", type: "maxLength", params: { max: 5 } },
          ],
          logic: "and",
        },
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "hello", "en");
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });

    test("should default to AND logic when logic is not specified", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        charLimit: 0,
        validation: {
          rules: [
            { id: "rule1", type: "minLength", params: { min: 10 } },
            { id: "rule2", type: "maxLength", params: { max: 5 } },
          ],
        },
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "hello", "en");
      expect(result.valid).toBe(false);
    });
  });

  describe("validation rules - OR logic", () => {
    test("should return valid when at least one rule passes", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        charLimit: 0,
        validation: {
          rules: [
            { id: "rule1", type: "minLength", params: { min: 10 } },
            { id: "rule2", type: "maxLength", params: { max: 20 } },
          ],
          logic: "or",
        },
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "hello", "en");
      expect(result.valid).toBe(true);
    });

    test("should return error when all rules fail", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        charLimit: 0,
        validation: {
          rules: [
            { id: "rule1", type: "minLength", params: { min: 10 } },
            { id: "rule2", type: "maxLength", params: { max: 3 } },
          ],
          logic: "or",
        },
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "hello", "en");
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });
  });

  describe("implicit validation for OpenText inputType", () => {
    test("should add implicit email validation for email inputType", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        inputType: "email",
        required: false,
        charLimit: 0,
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "invalid-email", "en");
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.ruleId === "__implicit_email__")).toBe(true);
    });

    test("should add implicit url validation for url inputType", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        inputType: "url",
        required: false,
        charLimit: 0,
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "not-a-url", "en");
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.ruleId === "__implicit_url__")).toBe(true);
    });

    test("should add implicit phone validation for phone inputType", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        inputType: "phone",
        required: false,
        charLimit: 0,
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "invalid-phone", "en");
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.ruleId === "__implicit_phone__")).toBe(true);
    });

    test("should not add implicit rule if explicit rule exists", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        inputType: "email",
        required: false,
        charLimit: 0,
        validation: {
          rules: [{ id: "rule1", type: "email", params: {} }],
        },
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "test@example.com", "en");
      expect(result.valid).toBe(true);
      expect(result.errors.some((e) => e.ruleId === "__implicit_email__")).toBe(false);
    });
  });

  describe("implicit validation for ContactInfo", () => {
    test("should add implicit email validation for email field", () => {
      const element: TSurveyElement = {
        id: "contact1",
        type: TSurveyElementTypeEnum.ContactInfo,
        headline: { default: "Contact Info" },
        firstName: { show: true, required: false, placeholder: { default: "First Name" } },
        lastName: { show: true, required: false, placeholder: { default: "Last Name" } },
        email: { show: true, required: false, placeholder: { default: "Email" } },
        phone: { show: false, required: false, placeholder: { default: "Phone" } },
        company: { show: false, required: false, placeholder: { default: "Company" } },
        required: false,
      } as unknown as TSurveyContactInfoElement;

      const result = validateElementResponse(element, ["John", "Doe", "invalid-email", "", ""], "en");
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.ruleId === "__implicit_email_field__")).toBe(true);
    });

    test("should add implicit phone validation for phone field", () => {
      const element: TSurveyElement = {
        id: "contact1",
        type: TSurveyElementTypeEnum.ContactInfo,
        headline: { default: "Contact Info" },
        firstName: { show: true, required: false, placeholder: { default: "First Name" } },
        lastName: { show: true, required: false, placeholder: { default: "Last Name" } },
        email: { show: false, required: false, placeholder: { default: "Email" } },
        phone: { show: true, required: false, placeholder: { default: "Phone" } },
        company: { show: false, required: false, placeholder: { default: "Company" } },
        required: false,
      } as unknown as TSurveyContactInfoElement;

      const result = validateElementResponse(element, ["John", "Doe", "", "invalid-phone", ""], "en");
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.ruleId === "__implicit_phone_field__")).toBe(true);
    });

    test("should not add implicit rule if explicit rule exists", () => {
      const element: TSurveyElement = {
        id: "contact1",
        type: TSurveyElementTypeEnum.ContactInfo,
        headline: { default: "Contact Info" },
        firstName: { show: true, required: false, placeholder: { default: "First Name" } },
        lastName: { show: true, required: false, placeholder: { default: "Last Name" } },
        email: { show: true, required: false, placeholder: { default: "Email" } },
        phone: { show: false, required: false, placeholder: { default: "Phone" } },
        company: { show: false, required: false, placeholder: { default: "Company" } },
        required: false,
        validation: {
          rules: [{ id: "rule1", type: "email", field: "email", params: {} }],
        },
      } as unknown as TSurveyContactInfoElement;

      const result = validateElementResponse(element, ["John", "Doe", "test@example.com", "", ""], "en");
      expect(result.valid).toBe(true);
      expect(result.errors.some((e) => e.ruleId === "__implicit_email_field__")).toBe(false);
    });
  });

  describe("field-specific validation for Address", () => {
    test("should validate specific field in address element", () => {
      const element: TSurveyElement = {
        id: "address1",
        type: TSurveyElementTypeEnum.Address,
        headline: { default: "Address" },
        addressLine1: { show: true, required: false, placeholder: { default: "Address Line 1" } },
        addressLine2: { show: false, required: false, placeholder: { default: "Address Line 2" } },
        city: { show: true, required: false, placeholder: { default: "City" } },
        state: { show: true, required: false, placeholder: { default: "State" } },
        zip: { show: true, required: false, placeholder: { default: "ZIP" } },
        country: { show: true, required: false, placeholder: { default: "Country" } },
        required: false,
        validation: {
          rules: [{ id: "rule1", type: "minLength", field: "city", params: { min: 3 } }],
        },
      } as unknown as TSurveyAddressElement;

      const result = validateElementResponse(element, ["123 Main St", "", "NY", "", "", ""], "en");
      expect(result.valid).toBe(false);
    });

    test("should validate correct field value", () => {
      const element: TSurveyElement = {
        id: "address1",
        type: TSurveyElementTypeEnum.Address,
        headline: { default: "Address" },
        addressLine1: { show: true, required: false, placeholder: { default: "Address Line 1" } },
        addressLine2: { show: false, required: false, placeholder: { default: "Address Line 2" } },
        city: { show: true, required: false, placeholder: { default: "City" } },
        state: { show: true, required: false, placeholder: { default: "State" } },
        zip: { show: true, required: false, placeholder: { default: "ZIP" } },
        country: { show: true, required: false, placeholder: { default: "Country" } },
        required: false,
        validation: {
          rules: [{ id: "rule1", type: "minLength", field: "city", params: { min: 3 } }],
        },
      } as unknown as TSurveyAddressElement;

      const result = validateElementResponse(element, ["123 Main St", "", "New York", "", "", ""], "en");
      expect(result.valid).toBe(true);
    });
  });

  describe("field-specific validation for ContactInfo", () => {
    test("should validate specific field in contact info element", () => {
      const element: TSurveyElement = {
        id: "contact1",
        type: TSurveyElementTypeEnum.ContactInfo,
        headline: { default: "Contact Info" },
        firstName: { show: true, required: false, placeholder: { default: "First Name" } },
        lastName: { show: true, required: false, placeholder: { default: "Last Name" } },
        email: { show: true, required: false, placeholder: { default: "Email" } },
        phone: { show: true, required: false, placeholder: { default: "Phone" } },
        company: { show: false, required: false, placeholder: { default: "Company" } },
        required: false,
        validation: {
          rules: [{ id: "rule1", type: "minLength", field: "firstName", params: { min: 3 } }],
        },
      } as unknown as TSurveyContactInfoElement;

      const result = validateElementResponse(
        element,
        ["Jo", "Doe", "test@example.com", "1234567890", ""],
        "en"
      );
      expect(result.valid).toBe(false);
    });

    describe("field label prefix", () => {
      const buildElement = (firstNamePlaceholder: string): TSurveyElement =>
        ({
          id: "contact1",
          type: TSurveyElementTypeEnum.ContactInfo,
          headline: { default: "Contact Info" },
          firstName: { show: true, required: false, placeholder: { default: firstNamePlaceholder } },
          lastName: { show: true, required: false, placeholder: { default: "Last Name" } },
          email: { show: false, required: false, placeholder: { default: "Email" } },
          phone: { show: false, required: false, placeholder: { default: "Phone" } },
          company: { show: false, required: false, placeholder: { default: "Company" } },
          required: false,
          validation: {
            rules: [{ id: "rule1", type: "minLength", field: "firstName", params: { min: 3 } }],
          },
        }) as unknown as TSurveyContactInfoElement;

      const firstMessage = (firstNamePlaceholder: string): string | undefined => {
        const result = validateElementResponse(buildElement(firstNamePlaceholder), ["Jo", "Doe"], "en");
        expect(result.valid).toBe(false);
        return result.errors[0].message;
      };

      test("should not double the colon when the label already ends with one", () => {
        expect(firstMessage("Nombre:")).toBe("Nombre: errors.min_length");
      });

      test("should strip a trailing full-width colon", () => {
        expect(firstMessage("名前：")).toBe("名前: errors.min_length");
      });

      test("should keep a single colon for a label without one", () => {
        expect(firstMessage("First Name")).toBe("First Name: errors.min_length");
      });

      test("should omit the prefix when the label is only punctuation", () => {
        expect(firstMessage(":")).toBe("errors.min_length");
      });
    });
  });
});
