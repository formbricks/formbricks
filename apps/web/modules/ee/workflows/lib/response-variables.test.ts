import { describe, expect, test } from "vitest";
import {
  buildWorkflowResponseLink,
  buildWorkflowSurveyInfoValues,
  getWorkflowSurveyInfoExample,
  listWorkflowSurveyInfo,
} from "./response-variables";

const names = (entries: { name: string }[]) => entries.map((entry) => entry.name);

describe("listWorkflowSurveyInfo", () => {
  test("lists the values only the server knows, and the response link, in the picker's fixed order", () => {
    const listed = names(listWorkflowSurveyInfo({ declaredKeys: [], isContactsEnabled: true }));

    expect(listed.slice(0, 16)).toEqual([
      "responseId",
      "responseLink",
      "surveyId",
      // The survey invite the response came from (ADR 0079): its catalog entry lands in its place.
      "inviteId",
      "contactId",
      "startedAt",
      "finishedAt",
      "durationSeconds",
      "language",
      "source",
      "url",
      "country",
      "browser",
      "os",
      "deviceType",
      "action",
    ]);
    expect(listed).toEqual(
      expect.arrayContaining(["openedByCreativeId", "openedByCreativeName", "utmSource", "visitUrls"])
    );
  });

  test("leaves out the IP address and finished", () => {
    const listed = names(listWorkflowSurveyInfo({ declaredKeys: [], isContactsEnabled: true }));

    expect(listed).not.toContain("ipAddress");
    expect(listed).not.toContain("finished");
  });

  test("lists the contact's ID only with the contacts licence", () => {
    expect(names(listWorkflowSurveyInfo({ declaredKeys: [], isContactsEnabled: false }))).not.toContain(
      "contactId"
    );
  });

  test("a survey's own field with a built-in name takes its place", () => {
    const listed = names(
      listWorkflowSurveyInfo({
        declaredKeys: ["country", "contactId", "responseLink"],
        isContactsEnabled: true,
      })
    );

    expect(listed).not.toContain("country");
    expect(listed).not.toContain("contactId");
    expect(listed).not.toContain("responseLink");
    expect(listed).toContain("browser");
  });

  test("gives each value its data type", () => {
    const byName = new Map(
      listWorkflowSurveyInfo({ declaredKeys: [], isContactsEnabled: true }).map((entry) => [
        entry.name,
        entry.dataType,
      ])
    );

    expect(byName.get("durationSeconds")).toBe("number");
    expect(byName.get("startedAt")).toBe("date");
    expect(byName.get("responseLink")).toBe("string");
    expect(byName.get("contactId")).toBe("string");
  });
});

describe("buildWorkflowResponseLink", () => {
  test("is the survey's Responses page with the response's ID, on the app's address", () => {
    expect(
      buildWorkflowResponseLink({
        webappUrl: "https://app.formbricks.com/",
        workspaceId: "ws1",
        surveyId: "sv1",
        responseId: "rs1",
      })
    ).toBe("https://app.formbricks.com/workspaces/ws1/surveys/sv1/responses?responseId=rs1");
  });

  test("keeps a path the app is served under", () => {
    expect(
      buildWorkflowResponseLink({
        webappUrl: "https://example.com/formbricks",
        workspaceId: "ws1",
        surveyId: "sv1",
        responseId: "rs1",
      })
    ).toBe("https://example.com/formbricks/workspaces/ws1/surveys/sv1/responses?responseId=rs1");
  });
});

describe("buildWorkflowSurveyInfoValues", () => {
  const response = {
    id: "clresponse0000000000000a",
    surveyId: "clsurvey00000000000000a",
    createdAt: new Date("2026-12-07T08:00:00.000Z"),
    updatedAt: new Date("2026-12-07T08:03:12.000Z"),
    finished: true,
    language: "de",
    data: {},
    variables: {},
    ttc: { _total: 192_400 },
    meta: {
      country: "DE",
      url: "https://surveys.example.com/s/abc?email=a@b.c",
      ipAddress: "203.0.113.7",
      userAgent: { browser: "Safari", os: "iOS", device: "mobile" },
      openedByCreativeId: "clcreative000000000000a",
      openedByCreativeName: "Winter banner",
    },
    contact: { id: "clcontact00000000000000a" },
  };
  const responseLink = "https://app.example.com/workspaces/ws1/surveys/sv1/responses?responseId=r";

  test("reads the values in the forms of the spec: timestamps in UTC, the duration as a number", () => {
    const values = buildWorkflowSurveyInfoValues({
      response,
      declaredKeys: [],
      isContactsEnabled: true,
      responseLink,
    });

    expect(values).toMatchObject({
      responseId: "clresponse0000000000000a",
      surveyId: "clsurvey00000000000000a",
      country: "DE",
      browser: "Safari",
      os: "iOS",
      deviceType: "mobile",
      startedAt: "2026-12-07T08:00:00.000Z",
      finishedAt: "2026-12-07T08:03:12.000Z",
      durationSeconds: 192,
      openedByCreativeId: "clcreative000000000000a",
      openedByCreativeName: "Winter banner",
      language: "de",
      contactId: "clcontact00000000000000a",
      responseLink,
    });
  });

  test("never reads the IP address or finished", () => {
    const values = buildWorkflowSurveyInfoValues({
      response,
      declaredKeys: [],
      isContactsEnabled: true,
      responseLink,
    });

    expect(values).not.toHaveProperty("ipAddress");
    expect(values).not.toHaveProperty("finished");
  });

  test("reads the contact's ID as empty without the contacts licence", () => {
    const values = buildWorkflowSurveyInfoValues({
      response,
      declaredKeys: [],
      isContactsEnabled: false,
      responseLink,
    });

    expect(values).not.toHaveProperty("contactId");
  });

  test("reads the contact's ID as empty for a response without a contact", () => {
    const values = buildWorkflowSurveyInfoValues({
      response: { ...response, contact: null },
      declaredKeys: [],
      isContactsEnabled: true,
      responseLink,
    });

    expect(values).not.toHaveProperty("contactId");
  });

  test("gives no built-in value a name the survey declares, also when its own field is empty", () => {
    const values = buildWorkflowSurveyInfoValues({
      response,
      declaredKeys: ["country", "responseLink"],
      isContactsEnabled: true,
      responseLink,
    });

    expect(values).not.toHaveProperty("country");
    expect(values).not.toHaveProperty("responseLink");
    expect(values.browser).toBe("Safari");
  });
});

describe("getWorkflowSurveyInfoExample", () => {
  test("shows a timestamp in the form a run reads it", () => {
    expect(getWorkflowSurveyInfoExample("startedAt")).toBe("2026-12-07T08:00:00.000Z");
  });

  test("has none for a name it doesn't know", () => {
    expect(getWorkflowSurveyInfoExample("somethingElse")).toBeUndefined();
  });
});
