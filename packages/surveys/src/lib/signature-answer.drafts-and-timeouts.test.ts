import { STORED_URL, draftOf, drawn, setup } from "./__mocks__/signature-answer-fixtures";
import { afterEach, describe, expect, test, vi } from "vitest";
import { EMPTY_SIGNATURE, type SignatureValue } from "@formbricks/survey-ui";
import { FILE_UPLOAD_ERROR_NAMES } from "@formbricks/types/errors";
import {
  EMPTY_SIGNATURE_DRAFT,
  SIGNATURE_UPLOAD_TIMEOUT_MS,
  type SignatureAnswerState,
  clearSignatureAnswerState,
  clearSignatureDrafts,
  createSignatureDraftStore,
  getSignatureUploadError,
  hasSignatureAnswer,
  resolveSignatureAnswer,
  toSignatureAnswerData,
} from "./signature-answer";

describe("hasSignatureAnswer", () => {
  test("a drawn signature is an answer before it is uploaded", () => {
    expect(hasSignatureAnswer(draftOf(drawn), "")).toBe(true);
  });

  test("a saved URL is an answer even with nothing drawn", () => {
    expect(hasSignatureAnswer(EMPTY_SIGNATURE_DRAFT, STORED_URL)).toBe(true);
  });

  test("nothing drawn, typed or saved is no answer", () => {
    expect(hasSignatureAnswer(EMPTY_SIGNATURE_DRAFT, "")).toBe(false);
    expect(hasSignatureAnswer(draftOf({ ...EMPTY_SIGNATURE, typedName: "   " }), "")).toBe(false);
  });
});

describe("the visible tab decides whether the element is answered", () => {
  test("Type with an empty name after drawing is not an answer, so a required Signature shows the required error", () => {
    expect(hasSignatureAnswer(draftOf({ ...drawn, mode: "type", typedName: "" }), "")).toBe(false);
    expect(hasSignatureAnswer(draftOf({ ...drawn, mode: "type", typedName: "   " }), "")).toBe(false);
  });

  test("Draw with no drawing after typing a name is not an answer", () => {
    expect(hasSignatureAnswer(draftOf({ mode: "draw", strokes: [], typedName: "Ada" }), "")).toBe(false);
  });

  test("switching back to the tab that holds the signature makes it an answer again", () => {
    const both: SignatureValue = { ...drawn, typedName: "Ada" };
    expect(hasSignatureAnswer(draftOf({ ...both, mode: "type" }), "")).toBe(true);
    expect(hasSignatureAnswer(draftOf({ ...both, mode: "draw" }), "")).toBe(true);
  });

  test("a stored URL does not make an empty tab an answer once the pad holds input", () => {
    expect(hasSignatureAnswer(draftOf({ ...drawn, mode: "type", typedName: "" }), STORED_URL)).toBe(false);
  });

  test("after a reload (nothing kept in memory) the stored URL is the answer", () => {
    expect(hasSignatureAnswer(draftOf({ ...EMPTY_SIGNATURE, mode: "type" }), STORED_URL)).toBe(true);
  });

  test("an optional Signature switched to an empty tab after an upload replaces the stored answer with an empty one", () => {
    expect(toSignatureAnswerData("sig1", "", { savedUrl: STORED_URL, overwriteStored: false })).toEqual({
      sig1: "",
    });
    expect(toSignatureAnswerData("sig1", "", { savedUrl: "", overwriteStored: false })).toEqual({});
  });
});

describe("getSignatureUploadError", () => {
  test("uses the same wording File upload shows for the same failure", () => {
    const named = (name: string) => Object.assign(new Error("x"), { name });
    expect(getSignatureUploadError(named(FILE_UPLOAD_ERROR_NAMES.STORAGE_NOT_CONFIGURED))).toEqual({
      kind: "key",
      key: "errors.file_input.upload_service_unavailable",
    });
    expect(getSignatureUploadError(named(FILE_UPLOAD_ERROR_NAMES.STORAGE_UPLOAD_FAILED))).toEqual({
      kind: "key",
      key: "errors.file_input.upload_service_unavailable",
    });
    expect(getSignatureUploadError(named(FILE_UPLOAD_ERROR_NAMES.INVALID_FILE_NAME))).toEqual({
      kind: "key",
      key: "errors.file_input.invalid_file_name",
    });
    expect(getSignatureUploadError(new Error("boom"))).toEqual({
      kind: "key",
      key: "errors.file_input.upload_failed",
    });
    expect(getSignatureUploadError(undefined)).toEqual({
      kind: "key",
      key: "errors.file_input.upload_failed",
    });
  });

  test("a network failure, which is what an upload attempt rejects with offline, shows the upload-failed error", async () => {
    const offline = new TypeError("Failed to fetch");
    const uploadPng = vi.fn<() => Promise<string>>().mockRejectedValue(offline);
    const { exportPng } = setup();

    const result = await resolveSignatureAnswer({
      draft: draftOf(drawn),
      savedUrl: "",
      exportPng,
      uploadPng,
    });

    expect(result).toEqual({ status: "error", error: offline });
    expect(getSignatureUploadError(offline)).toEqual({
      kind: "key",
      key: "errors.file_input.upload_failed",
    });
  });

  test("a too-large file shows the server's own message", () => {
    const error = Object.assign(new Error("File size exceeds the size limit"), {
      name: FILE_UPLOAD_ERROR_NAMES.FILE_TOO_LARGE,
    });
    expect(getSignatureUploadError(error)).toEqual({
      kind: "message",
      message: "File size exceeds the size limit",
    });
  });
});

describe("upload timeout and empty responses", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a stalled upload fails with the upload-unavailable error instead of locking the card", async () => {
    vi.useFakeTimers();
    const { exportPng } = setup();
    const uploadPng = vi.fn(() => new Promise<string>(() => undefined));
    const pending = resolveSignatureAnswer({ draft: draftOf(drawn), savedUrl: "", exportPng, uploadPng });

    await vi.advanceTimersByTimeAsync(SIGNATURE_UPLOAD_TIMEOUT_MS - 1);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;

    expect(result.status).toBe("error");
    expect(getSignatureUploadError(result.status === "error" ? result.error : undefined)).toEqual({
      kind: "key",
      key: "errors.file_input.upload_service_unavailable",
    });
  });

  test("an upload that finishes in time cancels the timer", async () => {
    vi.useFakeTimers();
    const { exportPng, uploadPng } = setup();
    const result = await resolveSignatureAnswer({
      draft: draftOf(drawn),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(result.status).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  test("an upload that resolves with an empty URL is an error, never an empty answer", async () => {
    const { exportPng } = setup();
    for (const empty of ["", undefined as unknown as string]) {
      const result = await resolveSignatureAnswer({
        draft: draftOf(drawn),
        savedUrl: "",
        exportPng,
        uploadPng: () => Promise.resolve(empty),
      });
      expect(result.status).toBe("error");
    }
  });
});

describe("Clear and the stored URL", () => {
  const stateWithSavedUpload = (): SignatureAnswerState => ({
    draft: draftOf(drawn, { fingerprint: "strokes:x", url: STORED_URL }),
    savedUrl: STORED_URL,
    overwriteStored: false,
  });

  test("Clear leaves nothing that could be submitted: no strokes, no cached upload, no saved URL", () => {
    const cleared = clearSignatureAnswerState(stateWithSavedUpload());
    expect(cleared.draft).toEqual({ value: { mode: "draw", strokes: [], typedName: "" }, uploaded: null });
    expect(cleared.savedUrl).toBe("");
    expect(hasSignatureAnswer(cleared.draft, cleared.savedUrl)).toBe(false);
  });

  test("a fast Clear then Next never submits the stale URL and does not pass required validation", async () => {
    const cleared = clearSignatureAnswerState(stateWithSavedUpload());
    const { exportPng, uploadPng } = setup();
    const result = await resolveSignatureAnswer({ ...cleared, exportPng, uploadPng });

    expect(hasSignatureAnswer(cleared.draft, cleared.savedUrl)).toBe(false);
    expect(result).toMatchObject({ status: "ok", url: "" });
    expect(uploadPng).not.toHaveBeenCalled();
  });

  test("after Clear the stale stored answer is replaced with an empty one on the server", () => {
    const cleared = clearSignatureAnswerState(stateWithSavedUpload());
    expect(cleared.overwriteStored).toBe(true);
    expect(
      toSignatureAnswerData("sig1", "", {
        savedUrl: cleared.savedUrl,
        overwriteStored: cleared.overwriteStored,
      })
    ).toEqual({ sig1: "" });
  });

  test("clearing a signature that was never stored does not invent an answer", () => {
    const cleared = clearSignatureAnswerState({
      draft: draftOf(drawn),
      savedUrl: "",
      overwriteStored: false,
    });
    expect(cleared.overwriteStored).toBe(false);
    expect(
      toSignatureAnswerData("sig1", "", {
        savedUrl: cleared.savedUrl,
        overwriteStored: cleared.overwriteStored,
      })
    ).toEqual({});
  });

  test("a URL is always the answer", () => {
    expect(toSignatureAnswerData("sig1", STORED_URL, { savedUrl: "", overwriteStored: true })).toEqual({
      sig1: STORED_URL,
    });
  });
});

describe("clearSignatureDrafts", () => {
  test("forgets every drawing and typed name", () => {
    const store = createSignatureDraftStore();
    store.set("sig1", draftOf(drawn));
    store.set("sig2", draftOf({ ...EMPTY_SIGNATURE, mode: "type", typedName: "Ada" }));
    clearSignatureDrafts(store);
    expect(store.size).toBe(0);
  });
});
