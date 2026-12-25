import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { buildSurvey, i18n, navButton, renderSurvey, screen } from "./__fixtures__/rendered-survey";

afterEach(cleanup);

const field = (id: string, label: string, overrides: Record<string, unknown> = {}) => ({
  id,
  label: i18n(label),
  required: false,
  inputType: "text",
  ...overrides,
});

const form = (fields: Record<string, unknown>[], overrides: Record<string, unknown> = {}) => ({
  id: "org",
  type: "formFields",
  headline: i18n("Tell us about your organization"),
  required: fields.some(({ required }) => required),
  fields,
  ...overrides,
});

const describedBy = (input: HTMLElement): string =>
  document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent ?? "";

describe("Form fields question", () => {
  test("shows every field on one card and submits only the filled ones, by field id", async () => {
    const user = userEvent.setup({ delay: null });
    const onResponse = vi.fn<NonNullable<SurveyContainerProps["onResponse"]>>();
    renderSurvey(
      buildSurvey({
        elements: [
          form([
            field("name", "Organization name", { required: true, placeholder: i18n("Acme Inc.") }),
            field("site", "Website", { inputType: "url" }),
            field("about", "About", { longAnswer: true }),
          ]),
        ],
      }),
      { onResponse }
    );

    const name = await screen.findByLabelText<HTMLInputElement>("Organization name*");
    expect(name.placeholder).toBe("Acme Inc.");
    expect(screen.getByLabelText<HTMLInputElement>("Website").type).toBe("url");
    expect(screen.getByLabelText("About").tagName).toBe("TEXTAREA");

    await user.type(name, "Formbricks");
    await user.type(screen.getByLabelText("About"), "x");
    await user.clear(screen.getByLabelText("About"));
    fireEvent.click(navButton("common.finish"));

    await waitFor(() =>
      expect(onResponse).toHaveBeenCalledWith(
        expect.objectContaining({ data: { org: { name: "Formbricks" } } })
      )
    );
  });

  test("shows each error next to its field, and fixing one field leaves the others' errors", async () => {
    const user = userEvent.setup({ delay: null });
    const onResponse = vi.fn<NonNullable<SurveyContainerProps["onResponse"]>>();
    renderSurvey(
      buildSurvey({
        elements: [
          form([
            field("name", "Organization name", { required: true }),
            field("mail", "Work email", { inputType: "email" }),
            field("site", "Website"),
          ]),
        ],
      }),
      { onResponse }
    );

    await user.type(await screen.findByLabelText("Work email"), "not-an-email");
    fireEvent.click(navButton("common.finish"));

    await waitFor(() =>
      expect(describedBy(screen.getByLabelText("Organization name*"))).toBe("Please fill out this field")
    );
    expect(describedBy(screen.getByLabelText("Work email"))).toBe("Please enter a valid email address");
    expect(screen.getByLabelText("Website").getAttribute("aria-invalid")).toBeNull();
    expect(onResponse).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Organization name*"), "Formbricks");
    expect(screen.getByLabelText("Organization name*").getAttribute("aria-invalid")).toBeNull();
    expect(describedBy(screen.getByLabelText("Work email"))).toBe("Please enter a valid email address");
  });

  test("scrolls to the first invalid field with its label, and focuses it", async () => {
    const user = userEvent.setup({ delay: null });
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    renderSurvey(
      buildSurvey({
        elements: [
          form([field("name", "Organization name"), field("mail", "Work email", { inputType: "email" })]),
        ],
      })
    );

    const mail = await screen.findByLabelText("Work email");
    await user.type(mail, "not-an-email");
    scrollIntoView.mockClear();
    fireEvent.click(navButton("common.finish"));

    await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(mail.closest("[data-form-field]")));
    expect(mail.closest("[data-form-field]")?.textContent).toContain("Work email");
    expect(document.activeElement).toBe(mail);
    scrollIntoView.mockRestore();
  });

  test("takes a decimal number, and leaves out a field holding only spaces", async () => {
    const user = userEvent.setup({ delay: null });
    const onResponse = vi.fn<NonNullable<SurveyContainerProps["onResponse"]>>();
    renderSurvey(
      buildSurvey({
        elements: [form([field("size", "Size", { inputType: "number" }), field("note", "Note")])],
      }),
      { onResponse }
    );

    await user.type(await screen.findByLabelText("Size"), "1.5");
    await user.type(screen.getByLabelText("Note"), "  ");
    fireEvent.click(navButton("common.finish"));

    await waitFor(() =>
      expect(onResponse).toHaveBeenCalledWith(expect.objectContaining({ data: { org: { size: "1.5" } } }))
    );
  });

  test("a form without required fields can be left empty", async () => {
    const onFinished = vi.fn<NonNullable<SurveyContainerProps["onFinished"]>>();
    renderSurvey(buildSurvey({ elements: [form([field("a", "First"), field("b", "Second")])] }), {
      onFinished,
    });

    await screen.findByLabelText("First");
    fireEvent.click(navButton("common.finish"));

    await waitFor(() => expect(onFinished).toHaveBeenCalled());
  });

  test("going Back to a form the link filled in part keeps what the respondent typed", async () => {
    const user = userEvent.setup({ delay: null });
    const onResponse = vi.fn<NonNullable<SurveyContainerProps["onResponse"]>>();
    const note = { id: "note", type: "openText", headline: i18n("Anything else?"), required: false };
    renderSurvey(
      buildSurvey({
        elements: [
          form([field("name", "Organization name"), field("site", "Website")]),
          { ...note, inputType: "text", charLimit: { enabled: false } },
        ],
      }),
      { onResponse, prefillResponseData: { org: { name: "Acme" } } }
    );

    const name = await screen.findByLabelText<HTMLInputElement>("Organization name");
    await waitFor(() => expect(name.value).toBe("Acme"));
    await user.type(screen.getByLabelText("Website"), "acme.com");
    fireEvent.click(navButton("common.next"));

    // The stack drops the answered page after its animation; only then does Back open it anew.
    await waitFor(() => expect(screen.queryByLabelText("Website")).toBeNull(), { timeout: 3000 });
    await waitFor(() => fireEvent.click(navButton("common.back")));

    const website = await screen.findByLabelText<HTMLInputElement>("Website");
    // The page applies the link's answers in a mount effect, which Preact runs after the next paint.
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    expect(website.value).toBe("acme.com");
    onResponse.mockClear();
    fireEvent.click(navButton("common.next"));

    await waitFor(() =>
      expect(onResponse).toHaveBeenCalledWith(
        expect.objectContaining({ data: { org: { name: "Acme", site: "acme.com" } } })
      )
    );
  });
});
