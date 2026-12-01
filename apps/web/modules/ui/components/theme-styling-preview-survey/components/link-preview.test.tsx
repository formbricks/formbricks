import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LinkPreview } from "./link-preview";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

const card = {
  title: "New Survey",
  description: "Please complete this survey.",
  faviconUrl: null,
  imageUrl: null,
  imageSrc: "/api/v1/client/og?brandColor=%231e40af&name=New%20Survey",
  domain: "surveys.electrolux.com",
};

describe("LinkPreview", () => {
  afterEach(() => cleanup());

  // ENG-7400: the domain in small caps, as chat apps show it, not uppercased.
  test("shows the domain in small caps, keeping its letters as typed", () => {
    render(<LinkPreview card={card} />);

    const domain = screen.getByText("surveys.electrolux.com");
    expect(domain.className).toContain("[font-variant:small-caps]");
    expect(domain.className).not.toContain("uppercase");
  });

  test("titles the card and the browser tab with the sample survey's title", () => {
    render(<LinkPreview card={card} />);

    expect(screen.getAllByText("New Survey")).toHaveLength(2);
  });
});
