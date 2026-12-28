import { vi } from "vitest";
import { EMPTY_SIGNATURE, type SignatureValue } from "@formbricks/survey-ui";
import { type SignatureDraft, type resolveSignatureAnswer } from "../signature-answer";

export const STORED_URL = "/storage/ws1/private/surveys/survey1/elements/sig1/signature--fid--abc.png";

export const drawn: SignatureValue = {
  ...EMPTY_SIGNATURE,
  strokes: [
    [
      { x: 0.1, y: 0.5 },
      { x: 0.8, y: 0.5 },
    ],
  ],
};
export const draftOf = (
  value: SignatureValue,
  uploaded: SignatureDraft["uploaded"] = null
): SignatureDraft => ({
  value,
  uploaded,
});

type SignatureCallbacks = Pick<Parameters<typeof resolveSignatureAnswer>[0], "exportPng" | "uploadPng">;

export const setup = (overrides: Partial<SignatureCallbacks> = {}) => {
  const exportPng = vi.fn<SignatureCallbacks["exportPng"]>(
    overrides.exportPng ?? (() => Promise.resolve("data:image/png;base64,AAAA"))
  );
  const uploadPng = vi.fn<SignatureCallbacks["uploadPng"]>(
    overrides.uploadPng ?? (() => Promise.resolve(STORED_URL))
  );
  return { exportPng, uploadPng };
};
