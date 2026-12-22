/** The networks a Social post shares to, in the order its page shows them. */
export const SOCIAL_NETWORKS = ["linkedin", "threads", "facebook", "reddit", "x"] as const;

export type TSocialNetwork = (typeof SOCIAL_NETWORKS)[number];

/**
 * The link as one network shares it. The network goes in the `source` link parameter, which the survey stores
 * in the response's `meta.source`, so a Social post's numbers can be split by network.
 */
const tagWithNetwork = (link: string, network: TSocialNetwork): string => {
  const url = new URL(link);
  url.searchParams.set("source", network);
  return url.toString();
};

const withParams = (base: string, params: Record<string, string>): string => {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
};

const SHARE_PAGES: Record<TSocialNetwork, (link: string, text: string) => string> = {
  linkedin: (link, text) =>
    withParams("https://www.linkedin.com/shareArticle", { mini: "true", url: link, title: text }),
  threads: (link, text) => withParams("https://www.threads.net/intent/post", { text: `${text} ${link}` }),
  facebook: (link) => withParams("https://www.facebook.com/sharer/sharer.php", { u: link }),
  reddit: (link, text) => withParams("https://www.reddit.com/submit", { url: link, title: text }),
  x: (link, text) => withParams("https://twitter.com/intent/tweet", { text, url: link }),
};

/** One share page per network, each sharing the link tagged with that network. */
export const getSocialShareLinks = (
  link: string,
  text: string
): { network: TSocialNetwork; shareUrl: string }[] =>
  SOCIAL_NETWORKS.map((network) => ({
    network,
    shareUrl: SHARE_PAGES[network](tagWithNetwork(link, network), text),
  }));
