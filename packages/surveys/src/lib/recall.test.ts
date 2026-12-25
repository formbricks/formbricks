import { describe, expect, test, vi } from "vitest";
import { type TResponseData, type TResponseVariables } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { type TSurveyOpenTextElement } from "@formbricks/types/surveys/elements";
import { parseRecallInformation, replaceRecallInfo } from "./recall";

// Mock getLocalizedValue (assuming path and simple behavior)
vi.mock("./i18n", () => ({
  getLocalizedValue: (localizedString: Record<string, string> | undefined, languageCode: string): string => {
    if (!localizedString) return "";
    return localizedString[languageCode] || ""; // Simplified mock: return value for lang or empty string
  },
}));

describe("replaceRecallInfo", () => {
  test("leaves a token whose id is no question, field or form field path as text", () => {
    // The check for external links reads ids with the same pattern: an id only the survey resolved would
    // let a fallback put a link into a survey that may not have one.
    const token = "#recall:a.b.c/fallback:ref=https://example.com#";
    expect(replaceRecallInfo(token, {}, {})).toBe(token);
  });

  const responseData: TResponseData = {
    name: "John Doe",
    email: "john.doe@example.com",
    age: 30,
    tags: ["beta", "user"],
    emptyArray: [],
  };

  const variables: TResponseVariables = {
    productName: "Formbricks",
    userRole: "Admin",
  };

  test("should replace recall info from responseData", () => {
    const text = "Welcome, #recall:name/fallback:Guest#! Your email is #recall:email/fallback:N/A#.";
    const expected = "Welcome, John Doe! Your email is john.doe@example.com.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should replace recall info from variables if not in responseData", () => {
    const text = "Product: #recall:productName/fallback:N/A#. Role: #recall:userRole/fallback:User#.";
    const expected = "Product: Formbricks. Role: Admin.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should use fallback if value is not found in responseData or variables", () => {
    const text = "Your organization is #recall:orgName/fallback:DefaultOrg#.";
    const expected = "Your organization is DefaultOrg.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should handle nbsp in fallback", () => {
    const text = "Status: #recall:status/fallback:Pending&nbsp;Review#.";
    const expected = "Status: Pending& ;Review.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("shows an impossible date as text and uses the fallback for a missing answer", () => {
    const text = "First: #recall:first/fallback:N/A#. Second: #recall:second/fallback:N/A#.";
    expect(replaceRecallInfo(text, { first: "30-02-2023" }, {})).toBe("First: 30-02-2023. Second: N/A.");
  });

  test("should join array values with a comma and space", () => {
    const text = "Tags: #recall:tags/fallback:none#.";
    const expected = "Tags: beta, user.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("preserves the display of numeric and record answers", () => {
    const text = "Score: #recall:score/fallback:N/A#. Contact: #recall:contact/fallback:N/A#.";
    expect(replaceRecallInfo(text, { score: 0, contact: { firstName: "Jamie" } }, {})).toBe(
      "Score: 0. Contact: [object Object]."
    );
  });

  test("should handle empty array values, replacing with fallback", () => {
    const text = "Categories: #recall:emptyArray/fallback:No&nbsp;Categories#.";
    const expected = "Categories: No& ;Categories.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should handle multiple recall patterns in a single string", () => {
    const text =
      "Hi #recall:name/fallback:User#, welcome to #recall:productName/fallback:Our Product#. Your role is #recall:userRole/fallback:Member#.";
    const expected = "Hi John Doe, welcome to Formbricks. Your role is Admin.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should return original text if no recall pattern is found", () => {
    const text = "This is a normal text without recall info.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(text);
  });

  test("should handle recall ID not found, using fallback", () => {
    const text = "Value: #recall:nonExistent/fallback:FallbackValue#.";
    const expected = "Value: FallbackValue.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should handle if recall info is incomplete (e.g. missing fallback part), effectively using empty fallback", () => {
    // This specific pattern is not fully matched by extractRecallInfo, leading to no replacement.
    // The current extractRecallInfo expects #recall:ID/fallback:VALUE#
    const text = "Test: #recall:name#";
    const expected = "Test: #recall:name#"; // No change as pattern is not fully matched by extractRecallInfo
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should handle complex fallback with spaces and special characters encoded as nbsp", () => {
    const text =
      "Details: #recall:extraInfo/fallback:Value&nbsp;With&nbsp;Spaces# and #recall:anotherInfo/fallback:Default#";
    const expected = "Details: Value& ;With& ;Spaces and Default";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should handle fallback with only 'nbsp'", () => {
    const text = "Note: #recall:note/fallback:nbsp#.";
    const expected = "Note: .";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should handle fallback with only '&nbsp;'", () => {
    const text = "Note: #recall:note/fallback:&nbsp;#.";
    const expected = "Note: & ;.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });

  test("should handle fallback with '$nbsp;' (should not replace '$nbsp;')", () => {
    const text = "Note: #recall:note/fallback:$nbsp;#.";
    const expected = "Note: $ ;.";
    expect(replaceRecallInfo(text, responseData, variables)).toBe(expected);
  });
});

describe("parseRecallInformation", () => {
  // Re-use responseData and variables from the outer scope
  const responseData: TResponseData = {
    name: "John Doe",
    email: "john.doe@example.com",
    age: 30,
    registrationDate: "2023-01-15",
    tags: ["beta", "user"],
    emptyArray: [],
    city: "Testville",
  };

  const variables: TResponseVariables = {
    productName: "Formbricks",
    userRole: "Admin",
    lastLogin: "2024-03-10",
    surveyType: "Onboarding",
  };

  const baseQuestion: TSurveyOpenTextElement = {
    id: "survey1",
    type: TSurveyElementTypeEnum.OpenText,
    headline: { en: "Original Headline" },
    required: false,
    inputType: "text",
    charLimit: { enabled: false },
  };

  test.each([
    ["2023-01-15", new Date("2023-01-15")],
    ["15-01-2023", new Date(2023, 0, 15)],
  ])("localizes %s from an answer and a variable in the headline and subheader", (date, expectedDate) => {
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { "de-DE": "Antwort vom #recall:appointment/fallback:unbekannt#" },
      subheader: { "de-DE": "Termin am #recall:followup/fallback:unbekannt#" },
    };
    const result = parseRecallInformation(question, "de-DE", { appointment: date }, { followup: date });
    const expected = new Intl.DateTimeFormat("de-DE", { dateStyle: "full" }).format(expectedDate);

    expect(result.headline["de-DE"]).toBe(`Antwort vom ${expected}`);
    expect(result.subheader?.["de-DE"]).toBe(`Termin am ${expected}`);
  });

  test("looks up default text while localizing a day-first date with the configured language", () => {
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { default: "Termin am #recall:appointment/fallback:unbekannt#" },
      subheader: { default: "Antwort vom #recall:appointment/fallback:unbekannt#" },
    };
    const result = parseRecallInformation(question, "default", { appointment: "15-01-2023" }, {}, "de-DE");

    expect(result.headline.default).toBe("Termin am Sonntag, 15. Januar 2023");
    expect(result.subheader?.default).toBe("Antwort vom Sonntag, 15. Januar 2023");
  });

  test("localizes a day-first date in a rich-text template and a plain-text label", () => {
    const token = "#recall:appointment/fallback:unbekannt#";
    const dateResponseData = { appointment: "15-01-2023" };

    expect(
      replaceRecallInfo(`<p>Termin am ${token}</p>`, dateResponseData, {}, "default", "rich", "de-DE")
    ).toBe("<p>Termin am Sonntag, 15. Januar 2023</p>");
    expect(replaceRecallInfo(`Termin am ${token}`, dateResponseData, {}, "default", "text", "de-DE")).toBe(
      "Termin am Sonntag, 15. Januar 2023"
    );
  });

  test("should replace recall info in headline", () => {
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { en: "Welcome, #recall:name/fallback:Guest#!" },
    };
    const expectedHeadline = "Welcome, John Doe!";
    const result = parseRecallInformation(question, "en", responseData, variables);
    expect(result.headline.en).toBe(expectedHeadline);
  });

  test("does not throw when the language code is not a content key", () => {
    // After canonicalization, content is keyed "hi-IN"/"default"; an SDK may still request legacy "hi".
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { default: "Welcome!", "hi-IN": "स्वागत है" },
      subheader: { default: "Subtitle", "hi-IN": "उपशीर्षक" },
    };
    expect(() => parseRecallInformation(question, "hi", responseData, variables)).not.toThrow();
  });

  test("should replace recall info in subheader", () => {
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { en: "Main Question" },
      subheader: { en: "Details: #recall:productName/fallback:N/A#." },
    };
    const expectedSubheader = "Details: Formbricks.";
    const result = parseRecallInformation(question, "en", responseData, variables);
    expect(result.subheader?.en).toBe(expectedSubheader);
  });

  test("should replace recall info in both headline and subheader", () => {
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { en: "User: #recall:name/fallback:User#" },
      subheader: { en: "Survey: #recall:surveyType/fallback:General#" },
    };
    const result = parseRecallInformation(question, "en", responseData, variables);
    expect(result.headline.en).toBe("User: John Doe");
    expect(result.subheader?.en).toBe("Survey: Onboarding");
  });

  test("should not change text if no recall info is present", () => {
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { en: "A simple question." },
      subheader: { en: "With a simple subheader." },
    };
    const result = parseRecallInformation(
      JSON.parse(JSON.stringify(question)),
      "en",
      responseData,
      variables
    );
    expect(result.headline.en).toBe(question.headline.en);
    expect(result.subheader?.en).toBe(question.subheader?.en);
  });

  test("should handle undefined subheader gracefully", () => {
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { en: "Question with #recall:name/fallback:User#" },
      subheader: undefined,
    };
    const result = parseRecallInformation(question, "en", responseData, variables);
    expect(result.headline.en).toBe("Question with John Doe");
    expect(result.subheader).toBeUndefined();
  });

  test("should not modify subheader if languageCode content is missing, even if recall is in other lang", () => {
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { en: "Hello #recall:name/fallback:User#" },
      subheader: { fr: "Bonjour #recall:name/fallback:Utilisateur#", en: "" },
    };
    const result = parseRecallInformation(question, "en", responseData, variables);
    expect(result.headline.en).toBe("Hello John Doe");
    expect(result.subheader?.en).toBe("");
    expect(result.subheader?.fr).toBe("Bonjour #recall:name/fallback:Utilisateur#");
  });

  test("should handle malformed recall string (empty ID) leading to no replacement for that pattern", () => {
    // This tests extractId returning null because extractRecallInfo won't match '#recall:/fallback:foo#'
    // due to idPattern requiring at least one char for ID.
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { en: "Malformed: #recall:/fallback:foo# and valid: #recall:name/fallback:User#" },
    };
    const result = parseRecallInformation(question, "en", responseData, variables);
    expect(result.headline.en).toBe("Malformed: #recall:/fallback:foo# and valid: John Doe");
  });

  test("should use empty string for empty fallback value", () => {
    // This tests extractFallbackValue returning ""
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { en: "Data: #recall:nonExistentData/fallback:#" },
    };
    const result = parseRecallInformation(question, "en", responseData, variables);
    expect(result.headline.en).toBe("Data: "); // nonExistentData not found, empty fallback used
  });

  test("should handle recall info if subheader is present but no text for languageCode", () => {
    const question: TSurveyOpenTextElement = {
      ...baseQuestion,
      headline: { en: "Headline #recall:name/fallback:User#" },
      subheader: { fr: "French subheader #recall:productName/fallback:Produit#", en: "" },
    };
    const result = parseRecallInformation(question, "en", responseData, variables);
    expect(result.headline.en).toBe("Headline John Doe");
    expect(result.subheader?.fr).toBe("French subheader #recall:productName/fallback:Produit#");
    expect(result.subheader?.en).toBe("");
  });
});

describe("recall of one form field", () => {
  const text = "Hi #recall:org.name/fallback:there#";

  test("inserts the field's answer, and the fallback when it was left empty", () => {
    expect(replaceRecallInfo(text, { org: { name: "Acme", site: "x" } }, {}, "en")).toBe("Hi Acme");
    expect(replaceRecallInfo(text, { org: { site: "x" } }, {}, "en")).toBe("Hi there");
    expect(replaceRecallInfo(text, {}, {}, "en")).toBe("Hi there");
  });
});
