import { describe, expect, test } from "vitest";
import { getWebsiteEmbedCode, getWebsiteEmbedPreviewSrc } from "./website-embed";

const LINK = "https://surveys.example.com/s/cldistribution00000000001";

describe("getWebsiteEmbedCode", () => {
  test("embeds the distribution's own link in embed mode", () => {
    expect(getWebsiteEmbedCode(LINK)).toContain(`src="${LINK}?embed=true"`);
  });

  test("keeps a query the link already carries", () => {
    expect(getWebsiteEmbedCode(`${LINK}?lang=de`)).toContain(`src="${LINK}?lang=de&embed=true"`);
  });
});

describe("getWebsiteEmbedPreviewSrc", () => {
  test("previews the same embed without storing responses, with the token a draft needs", () => {
    expect(getWebsiteEmbedPreviewSrc(LINK, "token")).toBe(
      `${LINK}?embed=true&preview=true&previewToken=token`
    );
  });
});
