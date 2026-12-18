import { cleanup, fireEvent, waitFor, within } from "@testing-library/preact";
import { afterEach, expect, test } from "vitest";
import { FILE_PICK_EVENT } from "@/lib/constants";
import { buildSurvey, byId, i18n, renderSurvey } from "./__fixtures__/rendered-survey";

/**
 * ENG-8308: the Android SDK opens its own file chooser from a tap on the survey's file input, then
 * hands the picked files back as a `formbricks:onFilePick` window event. That event is a contract with
 * every shipped Android SDK, so it is proven on the whole rendered survey.
 */

afterEach(() => {
  cleanup();
});

const fileUpload = (id: string, headline: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: "fileUpload",
  headline: i18n(headline),
  required: false,
  allowMultipleFiles: true,
  ...extra,
});

const dispatchNativePick = (files: { name: string; type: string; base64: string }[]): void => {
  globalThis.dispatchEvent(new CustomEvent(FILE_PICK_EVENT, { detail: files }));
};

const formOf = (id: string): HTMLElement => {
  const form = byId(id)?.closest("form");
  if (!form) throw new Error(`no form around the file input ${id}`);
  return form;
};

test("files picked natively upload into the File Upload question the respondent tapped", async () => {
  const survey = buildSurvey({
    blocks: [[fileUpload("receipt", "Your receipt"), fileUpload("damage", "A photo of the damage")]],
  });
  renderSurvey(survey);

  await waitFor(() => {
    expect(byId("damage")).not.toBeNull();
  });
  fireEvent.click(byId("damage") as HTMLElement);
  dispatchNativePick([
    { name: "IMG_0042.jpg", type: "image/jpeg", base64: "data:image/jpeg;base64,aGVsbG8=" },
  ]);

  await within(formOf("damage")).findByText("IMG_0042.jpg");
  expect(within(formOf("receipt")).queryByText("IMG_0042.jpg")).toBeNull();
});

// The SDK reads these two attributes off the input to filter its chooser and allow several files.
test("the file input tells the Android SDK's chooser which types and how many files to offer", async () => {
  const survey = buildSurvey({
    blocks: [
      [
        fileUpload("receipt", "Your receipt", { allowedFileExtensions: ["jpg", "jpeg", "pdf"] }),
        fileUpload("anything", "Anything else", { allowMultipleFiles: false }),
      ],
    ],
  });
  renderSurvey(survey);

  await waitFor(() => {
    expect(byId("receipt")).not.toBeNull();
  });
  const receipt = byId("receipt") as HTMLInputElement;
  expect(receipt.dataset.acceptExtensions).toBe("image/jpeg,application/pdf");
  expect(receipt.dataset.acceptMultiple).toBe("true");

  const anything = byId("anything") as HTMLInputElement;
  expect(anything.dataset.acceptExtensions).toBeUndefined();
  expect(anything.dataset.acceptMultiple).toBe("false");
});

test("a natively picked file of a type the question doesn't take is refused like a picked one", async () => {
  const survey = buildSurvey({
    elements: [fileUpload("receipt", "Your receipt", { allowedFileExtensions: ["pdf"] })],
  });
  renderSurvey(survey);

  await waitFor(() => {
    expect(byId("receipt")).not.toBeNull();
  });
  fireEvent.click(byId("receipt") as HTMLElement);
  dispatchNativePick([{ name: "IMG_0042.jpg", type: "image/jpeg", base64: "aGVsbG8=" }]);

  await within(formOf("receipt")).findByText("errors.file_input.no_valid_file_types_selected");
  expect(within(formOf("receipt")).queryByText("IMG_0042.jpg")).toBeNull();
});
