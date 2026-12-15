import { describe, expect, test } from "vitest";
import {
  defaultNewPhotoOptimization,
  defaultPhotoOptimizationInput,
  getPhotoOutputExtensions,
  preservePhotoOptimization,
} from "./photo-optimization";

describe("photo authoring boundaries", () => {
  test("defaults new questions and type conversions, preserving stored questions and explicit choices", () => {
    const current = [
      {
        elements: [
          { id: "old", type: "fileUpload" },
          { id: "converted", type: "openText" },
        ],
      },
    ];
    const incoming = [
      {
        elements: [
          { id: "old", type: "fileUpload" },
          { id: "converted", type: "fileUpload" },
          { id: "new", type: "fileUpload" },
          { id: "off", type: "fileUpload", optimizePhotos: false },
        ],
      },
    ];
    expect(
      defaultNewPhotoOptimization(incoming, current)[0].elements.map((element) => element.optimizePhotos)
    ).toEqual([undefined, true, true, false]);
    expect(incoming[0].elements[2]).not.toHaveProperty("optimizePhotos");
  });
  test("preserves legacy copies through another authoring boundary", () => {
    const copy = { ...preservePhotoOptimization({ id: "old", type: "fileUpload" }), id: "copy" };
    expect(defaultNewPhotoOptimization([{ elements: [copy] }])[0].elements[0]).toMatchObject({
      optimizePhotos: false,
    });
    expect(preservePhotoOptimization({ type: "fileUpload", optimizePhotos: true }).optimizePhotos).toBe(true);
  });
  test("does not mask malformed input before strict validation", () => {
    for (const blocks of [null, [null], [{ elements: [null] }]]) {
      const input = { blocks };
      expect(defaultPhotoOptimizationInput(input)).toBe(input);
    }
  });
  test("derives output permissions from accepted sources", () => {
    expect(getPhotoOutputExtensions(["heic"])).toEqual(["jpg", "png"]);
    expect(getPhotoOutputExtensions(["jpeg"])).toEqual(["jpg"]);
    expect(getPhotoOutputExtensions(["pdf"])).toEqual([]);
    expect(getPhotoOutputExtensions([])).toEqual(["jpg", "png"]);
  });
});
