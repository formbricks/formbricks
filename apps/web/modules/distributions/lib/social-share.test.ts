import { describe, expect, test } from "vitest";
import { getSocialShareLinks } from "./social-share";

const LINK = "https://forms.example.com/s/dist123";

const shareUrlOf = (network: string, link = LINK, text = "Tell us how we did") => {
  const share = getSocialShareLinks(link, text).find((item) => item.network === network);
  if (!share) throw new Error(`no ${network} share`);
  return new URL(share.shareUrl);
};

describe("getSocialShareLinks", () => {
  test("offers LinkedIn, Threads, Facebook, Reddit and X, in that order", () => {
    expect(getSocialShareLinks(LINK, "Survey").map(({ network }) => network)).toEqual([
      "linkedin",
      "threads",
      "facebook",
      "reddit",
      "x",
    ]);
  });

  test("each network shares the link tagged with that network as source", () => {
    expect(shareUrlOf("linkedin").searchParams.get("url")).toBe(`${LINK}?source=linkedin`);
    expect(shareUrlOf("facebook").searchParams.get("u")).toBe(`${LINK}?source=facebook`);
    expect(shareUrlOf("reddit").searchParams.get("url")).toBe(`${LINK}?source=reddit`);
    expect(shareUrlOf("x").searchParams.get("url")).toBe(`${LINK}?source=x`);
    expect(shareUrlOf("threads").searchParams.get("text")).toBe(`Tell us how we did ${LINK}?source=threads`);
  });

  test("opens each network's own share page", () => {
    expect(shareUrlOf("linkedin").origin + shareUrlOf("linkedin").pathname).toBe(
      "https://www.linkedin.com/shareArticle"
    );
    expect(shareUrlOf("threads").origin + shareUrlOf("threads").pathname).toBe(
      "https://www.threads.net/intent/post"
    );
    expect(shareUrlOf("facebook").origin + shareUrlOf("facebook").pathname).toBe(
      "https://www.facebook.com/sharer/sharer.php"
    );
    expect(shareUrlOf("reddit").origin + shareUrlOf("reddit").pathname).toBe("https://www.reddit.com/submit");
    expect(shareUrlOf("x").origin + shareUrlOf("x").pathname).toBe("https://twitter.com/intent/tweet");
  });

  test("passes the share text where the network takes one", () => {
    expect(shareUrlOf("linkedin").searchParams.get("title")).toBe("Tell us how we did");
    expect(shareUrlOf("reddit").searchParams.get("title")).toBe("Tell us how we did");
    expect(shareUrlOf("x").searchParams.get("text")).toBe("Tell us how we did");
  });

  test("keeps a link's own query and replaces a source it already has", () => {
    expect(shareUrlOf("x", `${LINK}?lang=de&source=newsletter`).searchParams.get("url")).toBe(
      `${LINK}?lang=de&source=x`
    );
  });
});
