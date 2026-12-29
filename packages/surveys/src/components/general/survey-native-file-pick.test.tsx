import { cleanup, fireEvent, waitFor, within } from "@testing-library/preact";
import { afterEach, expect, test, vi } from "vitest";
import { FILE_PICK_EVENT } from "@/lib/constants";
import { buildSurvey, byId, i18n, renderSurvey } from "./__fixtures__/rendered-survey";

// A 1 MB native size cap, so the oversized pick below is small to build.
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  NATIVE_PICK_MAX_FILE_MB: 1,
}));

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

test("a natively picked file past the native size cap is named in the error and never uploads", async () => {
  const survey = buildSurvey({ elements: [fileUpload("receipt", "Your receipt")] });
  renderSurvey(survey);

  await waitFor(() => {
    expect(byId("receipt")).not.toBeNull();
  });
  fireEvent.click(byId("receipt") as HTMLElement);
  // Unpadded base64 carries 3 bytes in every 4 characters: this is just past 1 MB.
  dispatchNativePick([{ name: "clip.mov", type: "video/quicktime", base64: "A".repeat(1_398_104) }]);

  await within(formOf("receipt")).findByText("errors.file_input.file_size_exceeded");
  expect(within(formOf("receipt")).queryByText("clip.mov")).toBeNull();
});

test("the native size error stays after the rest of the same pick uploads", async () => {
  const survey = buildSurvey({ elements: [fileUpload("receipt", "Your receipt")] });
  renderSurvey(survey);

  await waitFor(() => {
    expect(byId("receipt")).not.toBeNull();
  });
  fireEvent.click(byId("receipt") as HTMLElement);
  dispatchNativePick([
    { name: "clip.mov", type: "video/quicktime", base64: "A".repeat(1_398_104) },
    { name: "IMG_0042.jpg", type: "image/jpeg", base64: "aGVsbG8=" },
  ]);

  await within(formOf("receipt")).findByText("IMG_0042.jpg");
  expect(within(formOf("receipt")).getByText("errors.file_input.file_size_exceeded")).toBeTruthy();
});
