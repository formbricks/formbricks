/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { useKitImageUpload } from "./kit-image-input";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-hot-toast", () => ({ default: { error: vi.fn() } }));
vi.mock("@/modules/storage/file-upload-error", () => ({ showFileUploadErrorToast: vi.fn() }));
vi.mock("@/modules/ui/components/storage-not-configured-toast/lib/utils", () => ({
  showStorageNotConfiguredToast: vi.fn(),
}));

const png = new File(["x"], "logo.png", { type: "image/png" });

const setup = (uploadFile: () => Promise<unknown>, onUploadingChange?: (uploading: boolean) => void) =>
  renderHook(() =>
    useKitImageUpload({
      allowedFileExtensions: ["png"],
      uploadFailedMessage: "failed",
      uploadFile: uploadFile as never,
      isStorageConfigured: true,
      onUploaded: vi.fn(),
      onUploadingChange,
    })
  );

describe("useKitImageUpload onUploadingChange", () => {
  test("reports the start and the end of an upload", async () => {
    const onUploadingChange = vi.fn();
    const { result } = setup(
      () => Promise.resolve({ url: "https://cdn.example.com/a.png" }),
      onUploadingChange
    );

    await act(() => result.current.upload(png));

    expect(onUploadingChange.mock.calls).toEqual([[true], [false]]);
  });

  test("reports the end of a failed upload", async () => {
    const onUploadingChange = vi.fn();
    const { result } = setup(() => Promise.reject(new Error("boom")), onUploadingChange);

    await act(() => result.current.upload(png));

    expect(onUploadingChange.mock.calls).toEqual([[true], [false]]);
  });

  test("reports nothing for a file that is refused before uploading", async () => {
    const onUploadingChange = vi.fn();
    const { result } = setup(() => Promise.resolve({ url: "x" }), onUploadingChange);

    await act(() => result.current.upload(new File(["x"], "doc.pdf")));

    expect(onUploadingChange).not.toHaveBeenCalled();
  });

  test("works without the callback", async () => {
    const { result } = setup(() => Promise.resolve({ url: "https://cdn.example.com/a.png" }));
    await act(() => result.current.upload(png));
    expect(result.current.isUploading).toBe(false);
  });
});
