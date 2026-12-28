import { describe, expect, test } from "vitest";
import { readDistributionShareCard, writeDistributionShareCard } from "./share-card";

const languages = { defaultLanguage: "en-US", languageCodes: new Set(["en-US", "de"]) };

describe("readDistributionShareCard", () => {
  test("keys the default language by its code, as the survey's own text is read", () => {
    expect(
      readDistributionShareCard(
        {
          title: { default: "Hello", de: "Hallo" },
          description: { default: "Two minutes" },
          ogImage: "/storage/a.png",
        },
        "en-US"
      )
    ).toEqual({
      title: { "en-US": "Hello", de: "Hallo" },
      description: { "en-US": "Two minutes" },
      ogImage: "/storage/a.png",
    });
  });

  test("leaves out what isn't part of the card", () => {
    expect(readDistributionShareCard({ custom: "x", title: "not a map" }, "en-US")).toEqual({});
    expect(readDistributionShareCard(null, "en-US")).toEqual({});
  });
});

describe("writeDistributionShareCard", () => {
  test("stores the default language under `default` and keeps the stored keys that aren't the card's", () => {
    expect(
      writeDistributionShareCard(
        { title: { "en-US": "Hello", de: "Hallo" }, ogImage: "https://example.com/a.png" },
        { custom: "kept", title: { default: "Old" }, description: { default: "Old" } },
        languages
      )
    ).toEqual({
      ok: true,
      metadata: {
        custom: "kept",
        title: { default: "Hello", de: "Hallo" },
        ogImage: "https://example.com/a.png",
      },
    });
  });

  test("refuses a language the survey doesn't have, a map without the default language and a bad image", () => {
    const result = writeDistributionShareCard(
      {
        title: { fr: "Bonjour", "en-US": "Hi" },
        description: { de: "Hallo" },
        ogImage: "javascript:alert(1)",
      },
      {},
      languages
    );
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.issues.map((issue) => issue.name)).toEqual([
      "shareCard.title.fr",
      "shareCard.description",
      "shareCard.ogImage",
    ]);
  });
});
