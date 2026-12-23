import { STORED_URL, draftOf, drawn, setup } from "./__mocks__/signature-answer-fixtures";
import { describe, expect, test, vi } from "vitest";
import { EMPTY_SIGNATURE, type SignatureValue } from "@formbricks/survey-ui";
import { FILE_UPLOAD_ERROR_NAMES } from "@formbricks/types/errors";
import { EMPTY_SIGNATURE_DRAFT, resolveSignatureAnswer } from "./signature-answer";

const OTHER_URL = "/storage/ws1/private/surveys/survey1/elements/sig1/signature--fid--def.png";

describe("resolveSignatureAnswer (upload on Next)", () => {
  test("exports the signature, uploads it once and answers with the stored URL", async () => {
    const { exportPng, uploadPng } = setup();
    const result = await resolveSignatureAnswer({
      draft: draftOf(drawn),
      savedUrl: "",
      exportPng,
      uploadPng,
    });

    expect(exportPng).toHaveBeenCalledTimes(1);
    expect(uploadPng).toHaveBeenCalledWith("data:image/png;base64,AAAA");
    expect(result).toEqual({
      status: "ok",
      url: STORED_URL,
      uploaded: { fingerprint: expect.any(String), url: STORED_URL },
    });
  });

  test("pressing Next again with an unchanged signature does not upload a second copy", async () => {
    const { exportPng, uploadPng } = setup();
    const first = await resolveSignatureAnswer({ draft: draftOf(drawn), savedUrl: "", exportPng, uploadPng });
    if (first.status !== "ok") throw new Error("expected ok");

    const second = await resolveSignatureAnswer({
      draft: draftOf(drawn, first.uploaded),
      savedUrl: STORED_URL,
      exportPng,
      uploadPng,
    });

    expect(uploadPng).toHaveBeenCalledTimes(1);
    expect(exportPng).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ status: "ok", url: STORED_URL });
  });

  test("a changed signature is uploaded again and the new URL wins", async () => {
    const { exportPng, uploadPng } = setup({ uploadPng: () => Promise.resolve(OTHER_URL) });
    const redrawn: SignatureValue = {
      ...drawn,
      strokes: [...drawn.strokes, drawn.strokes[0].slice().reverse()],
    };

    const result = await resolveSignatureAnswer({
      draft: draftOf(redrawn, { fingerprint: "strokes:old", url: STORED_URL }),
      savedUrl: STORED_URL,
      exportPng,
      uploadPng,
    });

    expect(uploadPng).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: "ok", url: OTHER_URL });
  });

  test("a typed name switched back to the same text reuses the earlier upload", async () => {
    const { exportPng, uploadPng } = setup();
    const typed: SignatureValue = { mode: "type", strokes: [], typedName: "Ada" };
    const first = await resolveSignatureAnswer({ draft: draftOf(typed), savedUrl: "", exportPng, uploadPng });
    if (first.status !== "ok") throw new Error("expected ok");

    await resolveSignatureAnswer({
      draft: draftOf({ ...typed, typedName: "  Ada " }, first.uploaded),
      savedUrl: first.url,
      exportPng,
      uploadPng,
    });
    expect(uploadPng).toHaveBeenCalledTimes(1);
  });

  test("an unsigned optional Signature answers with nothing and uploads nothing", async () => {
    const { exportPng, uploadPng } = setup();
    const result = await resolveSignatureAnswer({
      draft: EMPTY_SIGNATURE_DRAFT,
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(result).toEqual({ status: "ok", url: "", uploaded: null });
    expect(exportPng).not.toHaveBeenCalled();
    expect(uploadPng).not.toHaveBeenCalled();
  });

  test("only the active tab is uploaded: Draw uploads the drawing, not the name kept behind the other tab", async () => {
    const { exportPng, uploadPng } = setup();
    const both: SignatureValue = { ...drawn, typedName: "Ada" };
    const first = await resolveSignatureAnswer({
      draft: draftOf({ ...both, mode: "draw" }),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(first).toMatchObject({ status: "ok", url: STORED_URL });
    expect(exportPng).toHaveBeenLastCalledWith({ ...both, mode: "draw" });
  });

  test("switching tabs changes which content is up to date: the same inputs upload again for the other tab", async () => {
    const { exportPng, uploadPng } = setup();
    const both: SignatureValue = { ...drawn, typedName: "Ada" };
    const drawnUpload = await resolveSignatureAnswer({
      draft: draftOf({ ...both, mode: "draw" }),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    if (drawnUpload.status !== "ok") throw new Error("expected ok");

    await resolveSignatureAnswer({
      draft: draftOf({ ...both, mode: "type" }, drawnUpload.uploaded),
      savedUrl: drawnUpload.url,
      exportPng,
      uploadPng,
    });
    expect(uploadPng).toHaveBeenCalledTimes(2);
  });

  test("going back to the tab that was uploaded reuses that upload: the inactive tab's edits do not matter", async () => {
    const { exportPng, uploadPng } = setup();
    const first = await resolveSignatureAnswer({ draft: draftOf(drawn), savedUrl: "", exportPng, uploadPng });
    if (first.status !== "ok") throw new Error("expected ok");

    const result = await resolveSignatureAnswer({
      draft: draftOf({ ...drawn, typedName: "typed later, behind the Draw tab" }, first.uploaded),
      savedUrl: first.url,
      exportPng,
      uploadPng,
    });
    expect(uploadPng).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: "ok", url: STORED_URL });
  });

  test("Type with an empty name is not signed even though a drawing is kept: nothing is exported, no URL answers", async () => {
    const { exportPng, uploadPng } = setup();
    const result = await resolveSignatureAnswer({
      draft: draftOf({ ...drawn, mode: "type", typedName: "" }),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(result).toEqual({ status: "ok", url: "", uploaded: null });
    expect(exportPng).not.toHaveBeenCalled();
    expect(uploadPng).not.toHaveBeenCalled();
  });

  test("Type with an empty name after an earlier upload does not answer with the stored drawing", async () => {
    const { exportPng, uploadPng } = setup();
    const uploaded = { fingerprint: "strokes:x", url: STORED_URL };
    const result = await resolveSignatureAnswer({
      draft: draftOf({ ...drawn, mode: "type", typedName: "" }, uploaded),
      savedUrl: STORED_URL,
      exportPng,
      uploadPng,
    });
    expect(result).toMatchObject({ status: "ok", url: "" });
    expect(uploadPng).not.toHaveBeenCalled();
  });

  test("an empty tab after an upload forgets the cached upload, so switching back uploads again (the server deleted the first image)", async () => {
    const { exportPng, uploadPng } = setup({
      uploadPng: vi
        .fn<() => Promise<string>>()
        .mockResolvedValueOnce(STORED_URL)
        .mockResolvedValueOnce(OTHER_URL),
    });
    const typedAnn: SignatureValue = { ...EMPTY_SIGNATURE, mode: "type", typedName: "Ann" };

    // Type "Ann" -> Next: uploaded.
    const first = await resolveSignatureAnswer({
      draft: draftOf(typedAnn),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(first).toMatchObject({ status: "ok", url: STORED_URL });
    if (first.status !== "ok") throw new Error("unreachable");

    // Back -> Draw (nothing drawn) -> Next: replaces the stored URL with "", the server queues the first image for deletion.
    const emptied = await resolveSignatureAnswer({
      draft: draftOf({ ...typedAnn, mode: "draw" }, first.uploaded),
      savedUrl: STORED_URL,
      exportPng,
      uploadPng,
    });
    expect(emptied).toMatchObject({ status: "ok", url: "", uploaded: null });
    if (emptied.status !== "ok") throw new Error("unreachable");

    // Back -> Type again -> Next: the first image is gone, so "Ann" must be uploaded again, not answered with its URL.
    const again = await resolveSignatureAnswer({
      draft: draftOf(typedAnn, emptied.uploaded),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(again).toMatchObject({ status: "ok", url: OTHER_URL });
    expect(uploadPng).toHaveBeenCalledTimes(2);
  });

  test("Draw with no drawing is not signed even though a typed name is kept", async () => {
    const { exportPng, uploadPng } = setup();
    const result = await resolveSignatureAnswer({
      draft: draftOf({ mode: "draw", strokes: [], typedName: "Ada" }),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(result).toEqual({ status: "ok", url: "", uploaded: null });
    expect(uploadPng).not.toHaveBeenCalled();
  });

  test("a bare tap is not a signature: nothing is exported or uploaded", async () => {
    const { exportPng, uploadPng } = setup();
    const tap: SignatureValue = { ...EMPTY_SIGNATURE, strokes: [[{ x: 0.5, y: 0.5 }]] };
    const result = await resolveSignatureAnswer({ draft: draftOf(tap), savedUrl: "", exportPng, uploadPng });
    expect(result).toMatchObject({ status: "ok", url: "" });
    expect(uploadPng).not.toHaveBeenCalled();
  });

  test("after a reload only the URL exists: it stays the answer and nothing is uploaded", async () => {
    const { exportPng, uploadPng } = setup();
    const result = await resolveSignatureAnswer({
      draft: EMPTY_SIGNATURE_DRAFT,
      savedUrl: STORED_URL,
      exportPng,
      uploadPng,
    });
    expect(result).toMatchObject({ status: "ok", url: STORED_URL });
    expect(uploadPng).not.toHaveBeenCalled();
  });

  test("an upload failure is reported, not thrown, and the next press tries again", async () => {
    const failure = Object.assign(new Error("down"), { name: FILE_UPLOAD_ERROR_NAMES.STORAGE_UPLOAD_FAILED });
    const uploadPng = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(STORED_URL);
    const { exportPng } = setup();

    const failed = await resolveSignatureAnswer({
      draft: draftOf(drawn),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(failed).toEqual({ status: "error", error: failure });

    const retried = await resolveSignatureAnswer({
      draft: draftOf(drawn),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(retried).toMatchObject({ status: "ok", url: STORED_URL });
    expect(uploadPng).toHaveBeenCalledTimes(2);
  });

  test("a failed export is reported as an error and nothing is uploaded", async () => {
    const { uploadPng } = setup();
    const exportPng = vi.fn(() => Promise.reject(new Error("Canvas 2D context is unavailable")));
    const result = await resolveSignatureAnswer({
      draft: draftOf(drawn),
      savedUrl: "",
      exportPng,
      uploadPng,
    });
    expect(result.status).toBe("error");
    expect(uploadPng).not.toHaveBeenCalled();
  });
});
