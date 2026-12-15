import { describe, expect, test, vi } from "vitest";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { getContrastRatio } from "@/lib/utils/colors";
import { type TEmailStyleKit, getEmailPickerLook, resolveEmailStyle } from "./resolve-email-style";

vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrl: (url: string | null | undefined) =>
    url?.startsWith("/storage/") ? `https://files.example.com${url}` : (url ?? ""),
}));

const styling = (overrides: Partial<TWorkspaceStyling> = {}): TWorkspaceStyling => ({
  allowStyleOverwrite: true,
  ...overrides,
});

/** A kit whose survey style sets every color an email follows. */
const fullSurveyStyle = styling({
  brandColor: { light: "#0f766e" },
  buttonTextColor: { light: "#ffffff" },
  cardBackgroundColor: { light: "#f0fdfa" },
  elementHeadlineColor: { light: "#134e4a" },
  background: { bgType: "color", bg: "#ccfbf1", brightness: 100 },
  footerLinkColor: { light: "#115e59" },
});

const kit = (overrides: Partial<TEmailStyleKit> = {}): TEmailStyleKit => ({
  styling: fullSurveyStyle,
  logo: { url: "/storage/ws1/public/kit-logo--fid--a.png" },
  email: null,
  ...overrides,
});

const AA = 4.5;

describe("resolveEmailStyle: colors the owner set for emails", () => {
  test("take the email style's own colors over the survey style, readable or not", () => {
    const style = resolveEmailStyle(
      kit({
        email: {
          brand: "#7C3AED",
          brandText: "#FDE68A",
          cardBackground: "#111827",
          // Unreadable on the card on purpose: an owner's own choice is not second-guessed.
          cardText: "#1f2937",
          canvasBackground: "#000000",
          canvasText: "#fafafa",
        },
      }),
      true
    );

    expect(style).toMatchObject({
      brandColor: "#7c3aed",
      brandTextColor: "#fde68a",
      cardBackgroundColor: "#111827",
      cardTextColor: "#1f2937",
      canvasBackgroundColor: "#000000",
      canvasTextColor: "#fafafa",
    });
  });
});

describe("resolveEmailStyle: unset fields follow the kit's survey style", () => {
  test("Brand, Brand text, Card, Canvas and their text come from the survey style", () => {
    expect(resolveEmailStyle(kit(), true)).toMatchObject({
      brandColor: "#0f766e",
      brandTextColor: "#ffffff",
      cardBackgroundColor: "#f0fdfa",
      cardTextColor: "#134e4a",
      canvasBackgroundColor: "#ccfbf1",
      canvasTextColor: "#115e59",
    });
  });

  test("an unset field follows even when the owner set the others", () => {
    const style = resolveEmailStyle(kit({ email: { brand: "#1d4ed8", cardBackground: null } }), true);

    expect(style.brandColor).toBe("#1d4ed8");
    expect(style.cardBackgroundColor).toBe("#f0fdfa");
  });

  test("Canvas background is the survey's page color as the survey shows it, brightness applied", () => {
    const style = resolveEmailStyle(
      kit({
        styling: { ...fullSurveyStyle, background: { bgType: "color", bg: "#ffffff", brightness: 50 } },
      }),
      true
    );

    expect(style.canvasBackgroundColor).toBe("#808080");
  });
});

describe("resolveEmailStyle: fallbacks when the survey style has none", () => {
  const bare = (): TEmailStyleKit => kit({ styling: styling() });

  test("Brand takes the survey default", () => {
    expect(resolveEmailStyle(bare(), true).brandColor).toBe("#1e40af");
  });

  test("Brand text is black or white, whichever reads on Brand", () => {
    expect(resolveEmailStyle(bare(), true).brandTextColor).toBe("#ffffff");
    expect(
      resolveEmailStyle(kit({ styling: styling({ brandColor: { light: "#fde047" } }) }), true).brandTextColor
    ).toBe("#000000");
  });

  test("Card background is white", () => {
    expect(resolveEmailStyle(bare(), true).cardBackgroundColor).toBe("#ffffff");
  });

  test("Card text is the headline color the survey derives from its brand", () => {
    // The survey's derived headline for the default brand #1e40af (brand mixed with black, made readable).
    expect(resolveEmailStyle(bare(), true).cardTextColor).toBe("#142a72");
  });

  test.each([
    ["no page background", undefined],
    ["an image background", { bgType: "image" as const, bg: "https://images.example.com/a.jpg" }],
    ["an animation background", { bgType: "animation" as const, bg: "https://videos.example.com/a.mp4" }],
    ["a page color that is not a hex color", { bgType: "color" as const, bg: "red" }],
  ])("Canvas background is the survey's default page color with %s", (_label, background) => {
    expect(resolveEmailStyle(kit({ styling: styling({ background }) }), true).canvasBackgroundColor).toBe(
      "#e2e8f0"
    );
  });

  test("Canvas text is the color the survey's footer would pick on that canvas", () => {
    // slate-700, the survey footer's subtle dark tone, reads on the default page color.
    expect(resolveEmailStyle(bare(), true).canvasTextColor).toBe("#334155");
    expect(
      resolveEmailStyle(kit({ styling: styling(), email: { canvasBackground: "#0f172a" } }), true)
        .canvasTextColor
    ).toBe("#f1f5f9");
  });

  test("a stored color that is not a hex color counts as unset", () => {
    const style = resolveEmailStyle(
      kit({ styling: styling({ brandColor: { light: "url(https://track.example.com)" } }) }),
      true
    );

    expect(style.brandColor).toBe("#1e40af");
  });
});

describe("resolveEmailStyle: an inherited text color must read on its resolved background", () => {
  test("Brand text from the survey's button is replaced when Brand is set for emails alone", () => {
    // The survey's white button text sat on its dark button; on a yellow Brand it would vanish.
    const style = resolveEmailStyle(kit({ email: { brand: "#facc15" } }), true);

    expect(style.brandTextColor).toBe("#000000");
  });

  test("Card text from the survey's headline is replaced on a dark card", () => {
    const style = resolveEmailStyle(kit({ email: { cardBackground: "#111827" } }), true);

    expect(style.cardTextColor).toBe("#ffffff");
  });

  test("the derived Card text is replaced too when the card is dark", () => {
    const style = resolveEmailStyle(
      kit({ styling: styling({ cardBackgroundColor: { light: "#0b0b0b" } }) }),
      true
    );

    expect(style.cardTextColor).toBe("#ffffff");
  });

  test("Canvas text from the survey's footer link color is replaced on a dark canvas", () => {
    const style = resolveEmailStyle(kit({ email: { canvasBackground: "#1e1b4b" } }), true);

    expect(style.canvasTextColor).toBe("#ffffff");
  });

  test("the automatic Canvas text reads on a mid-gray canvas too", () => {
    // The survey footer's pick here (white, about 4.23:1) falls short of AA; black reads (about 4.96:1).
    const style = resolveEmailStyle(
      kit({ styling: styling(), email: { canvasBackground: "#7b7b7b" } }),
      true
    );

    expect(style.canvasTextColor).toBe("#000000");
    expect(getContrastRatio(style.canvasTextColor, style.canvasBackgroundColor)).toBeGreaterThanOrEqual(AA);
  });

  test("a readable inherited color is kept as it is", () => {
    const style = resolveEmailStyle(kit({ email: { cardBackground: "#ffffff" } }), true);

    expect(style.cardTextColor).toBe("#134e4a");
    expect(getContrastRatio(style.cardTextColor, style.cardBackgroundColor)).toBeGreaterThanOrEqual(AA);
  });
});

describe("resolveEmailStyle: logo", () => {
  test("follows the kit's survey logo by default, as an absolute URL", () => {
    expect(resolveEmailStyle(kit(), true).logoUrl).toBe(
      "https://files.example.com/storage/ws1/public/kit-logo--fid--a.png"
    );
    expect(resolveEmailStyle(kit({ email: { logo: { type: "survey" } } }), true).logoUrl).toBe(
      "https://files.example.com/storage/ws1/public/kit-logo--fid--a.png"
    );
  });

  test("takes its own logo", () => {
    const style = resolveEmailStyle(
      kit({ email: { logo: { type: "custom", url: "/storage/ws1/public/email-logo--fid--b.png" } } }),
      true
    );

    expect(style.logoUrl).toBe("https://files.example.com/storage/ws1/public/email-logo--fid--b.png");
  });

  test("is none when set to none, when the survey hides its logo, or when the kit has none", () => {
    expect(resolveEmailStyle(kit({ email: { logo: { type: "none" } } }), true).logoUrl).toBeNull();
    expect(
      resolveEmailStyle(kit({ styling: { ...fullSurveyStyle, isLogoHidden: true } }), true).logoUrl
    ).toBeNull();
    expect(resolveEmailStyle(kit({ logo: null }), true).logoUrl).toBeNull();
  });
});

describe("resolveEmailStyle: footer and branding", () => {
  test("the footer's links sit on the canvas, so they are written in Canvas text, underlined, never Brand", () => {
    // A canvas close to Brand: a link in Brand would vanish on it.
    const style = resolveEmailStyle(
      kit({
        email: {
          brand: "#be123c",
          canvasBackground: "#be123d",
          canvasText: "#ffffff",
          footer:
            '<p><b>Acme</b> · <a href="https://acme.example.com" style="color:#000">acme.example.com</a></p>',
        },
      }),
      true
    );

    expect(style.footerHtml).toBe(
      '<p><b>Acme</b> · <a href="https://acme.example.com" style="color:#ffffff;text-decoration:underline">acme.example.com</a></p>'
    );
  });

  test("no footer text means no footer", () => {
    expect(resolveEmailStyle(kit(), true).footerHtml).toBeNull();
    expect(resolveEmailStyle(kit({ email: { footer: "" } }), true).footerHtml).toBeNull();
  });

  test("the Formbricks line follows the organization's setting", () => {
    expect(resolveEmailStyle(kit(), true).showFormbricksBranding).toBe(true);
    expect(resolveEmailStyle(kit(), false).showFormbricksBranding).toBe(false);
  });
});

describe("getEmailPickerLook", () => {
  test("names the resolved Brand, Brand text, Card background and Canvas background", () => {
    // Brand and Brand text set for emails; the card and canvas follow the survey style.
    expect(getEmailPickerLook(kit({ email: { brand: "#7C3AED", brandText: "#FEF08A" } }))).toEqual({
      brand: "#7c3aed",
      brandText: "#fef08a",
      cardBackground: "#f0fdfa",
      canvasBackground: "#ccfbf1",
    });
  });

  test("a kit with nothing set gets the email defaults", () => {
    expect(getEmailPickerLook({ styling: styling(), logo: null, email: null })).toEqual({
      brand: "#1e40af",
      brandText: "#ffffff",
      cardBackground: "#ffffff",
      canvasBackground: "#e2e8f0",
    });
  });

  test("keeps colors that are the same: each has its place in the swatch", () => {
    expect(
      getEmailPickerLook(kit({ email: { cardBackground: "#ffffff", canvasBackground: "#FFFFFF" } }))
    ).toMatchObject({ cardBackground: "#ffffff", canvasBackground: "#ffffff" });
  });

  test("gives the Brand text the email itself resolves when none is set", () => {
    // The survey's white button text doesn't read on a yellow Brand: black does.
    expect(getEmailPickerLook(kit({ email: { brand: "#fde047" } })).brandText).toBe("#000000");
  });
});

describe("resolveEmailStyle: font", () => {
  test("is the reader's system font until the owner picks one; it never follows the survey's web font", () => {
    expect(resolveEmailStyle(kit({ styling: styling({ fontFamily: "Lora" }) }), true).fontFamily).toBe(
      "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji'"
    );
  });

  test("is the stack of the email-safe font the owner picked", () => {
    expect(resolveEmailStyle(kit({ email: { font: "georgia" } }), true).fontFamily).toBe(
      "Georgia, 'Times New Roman', serif"
    );
  });
});
