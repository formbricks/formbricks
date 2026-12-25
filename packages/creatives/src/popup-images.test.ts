import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { popupView, section } from "./__fixtures__/popup";
import { getPopupImageUrls, loadPopupImages } from "./popup-images";

/** Stands in for the browser's image loading, which jsdom doesn't do: the test settles each URL. */
class FakeImage {
  static all: FakeImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = "";
  constructor() {
    FakeImage.all.push(this);
  }
}

const settled = vi.fn<() => void>();

beforeEach(() => {
  vi.useFakeTimers();
  FakeImage.all = [];
  vi.stubGlobal("Image", FakeImage);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  settled.mockReset();
});

describe("loadPopupImages", () => {
  test("knows every image a Pop-up draws: Section photos and Image items, top to bottom", () => {
    expect(getPopupImageUrls(popupView())).toEqual([
      "https://app.test/header.jpg",
      "https://app.test/logo.png",
    ]);
  });

  test("settles once every image has loaded or failed", async () => {
    const loading = loadPopupImages(popupView()).then(settled);
    const [photo, logo] = FakeImage.all;
    expect(FakeImage.all.map(({ src }) => src)).toEqual([
      "https://app.test/header.jpg",
      "https://app.test/logo.png",
    ]);

    photo.onload?.();
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    logo.onerror?.();
    await loading;
    expect(settled).toHaveBeenCalledTimes(1);
  });

  test("settles after 3 seconds at most, so a slow image never keeps the Pop-up away", async () => {
    const loading = loadPopupImages(popupView()).then(settled);

    await vi.advanceTimersByTimeAsync(2999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await loading;
    expect(settled).toHaveBeenCalledTimes(1);
  });

  test("settles at once without images", async () => {
    await loadPopupImages(popupView({ sections: [section()] }));

    expect(FakeImage.all).toHaveLength(0);
  });
});
