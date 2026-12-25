import { describe, expect, test } from "vitest";
import { getLinkPreviewCard } from "./card";

const survey = { title: "Customer survey", description: "Tell us how we did." };

describe("getLinkPreviewCard", () => {
  test("shows the share card's own title and description", () => {
    expect(
      getLinkPreviewCard({
        shareCard: { title: "Win a voucher", description: "Two minutes, five questions." },
        fallback: survey,
      })
    ).toMatchObject({ title: "Win a voucher", description: "Two minutes, five questions." });
  });

  test("an empty title or description falls back to the survey's", () => {
    expect(
      getLinkPreviewCard({ shareCard: { title: "", description: null }, fallback: survey })
    ).toMatchObject({ title: "Customer survey", description: "Tell us how we did." });
  });

  test("shows the share card's own image", () => {
    expect(
      getLinkPreviewCard({
        shareCard: { imageUrl: "/storage/ws/public/aeg.png" },
        fallback: survey,
        brandColor: "#cc0000",
      }).imageSrc
    ).toBe("/storage/ws/public/aeg.png");
  });

  test.each([null, ""])(
    "without an image (%j) it shows the generated card a link gets, in the brand color, with the shown title",
    (imageUrl) => {
      expect(
        getLinkPreviewCard({
          shareCard: { title: "AEG Service & Repair", imageUrl },
          fallback: survey,
          brandColor: "#cc0000",
        }).imageSrc
      ).toBe("/api/v1/client/og?brandColor=%23cc0000&name=AEG%20Service%20%26%20Repair");
    }
  );

  test("the generated card falls back to the default brand color, as the link metadata does", () => {
    expect(
      getLinkPreviewCard({ shareCard: {}, fallback: { title: "Survey", description: "" } }).imageSrc
    ).toBe("/api/v1/client/og?brandColor=%231e40af&name=Survey");
  });
});
