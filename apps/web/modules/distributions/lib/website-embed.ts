/**
 * A Website embed's code: its own link in an iframe, in embed mode (no page background around the survey).
 * The wrapper's markup is the one the old Share dialog gave, so an embed pasted from it looks the same.
 */

const withParams = (link: string, params: Record<string, string>): string => {
  const url = new URL(link);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
};

const getWebsiteEmbedSrc = (link: string) => withParams(link, { embed: "true" });

export const getWebsiteEmbedCode = (
  link: string
): string => `<div style="position: relative; height:80dvh; overflow:auto;">
  <iframe
    src="${getWebsiteEmbedSrc(link)}"
    frameborder="0" style="position: absolute; left:0; top:0; width:100%; height:100%; border:0;">
  </iframe>
</div>`;

/**
 * The embed as the editor previews it: preview mode stores no response, and the token shows the survey while
 * the embed is a draft (`createDraftPreviewToken`).
 */
export const getWebsiteEmbedPreviewSrc = (link: string, draftPreviewToken: string): string =>
  withParams(getWebsiteEmbedSrc(link), { preview: "true", previewToken: draftPreviewToken });
