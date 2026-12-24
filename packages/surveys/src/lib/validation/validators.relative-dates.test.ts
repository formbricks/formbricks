import type { TFunction } from "i18next";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { validators } from "./validators";

// Mock translation function - just return the key for testing
const mockTFn = vi.fn((key: string) => {
  return key;
});
const mockT = mockTFn as unknown as TFunction;

describe("validators", () => {
  describe("fileExtensionIsNot", () => {
    const fileUploadElement: TSurveyElement = {
      id: "file1",
      type: TSurveyElementTypeEnum.FileUpload,
      headline: { default: "Upload file" },
      required: false,
      allowMultipleFiles: false,
    };

    test("should return valid true when file extension does not match", () => {
      const result = validators.fileExtensionIsNot.check(
        ["https://example.com/file.pdf"],
        { extensions: ["jpg"] },
        fileUploadElement
      );
      expect(result.valid).toBe(true);
    });

    test("should return valid false when file extension matches", () => {
      const result = validators.fileExtensionIsNot.check(
        ["https://example.com/file.pdf"],
        { extensions: ["pdf"] },
        fileUploadElement
      );
      expect(result.valid).toBe(false);
    });

    test("should return valid true for files without extension", () => {
      const result = validators.fileExtensionIsNot.check(
        ["https://example.com/file"],
        { extensions: ["pdf"] },
        fileUploadElement
      );
      expect(result.valid).toBe(true);
    });

    test("should handle multiple files", () => {
      const result = validators.fileExtensionIsNot.check(
        ["https://example.com/file1.jpg", "https://example.com/file2.png"],
        { extensions: ["pdf"] },
        fileUploadElement
      );
      expect(result.valid).toBe(true);
    });

    test("should return valid false if any file matches forbidden extension", () => {
      const result = validators.fileExtensionIsNot.check(
        ["https://example.com/file1.pdf", "https://example.com/file2.jpg"],
        { extensions: ["pdf"] },
        fileUploadElement
      );
      expect(result.valid).toBe(false);
    });

    test("should return valid true when value is empty", () => {
      const result = validators.fileExtensionIsNot.check([], { extensions: ["pdf"] }, fileUploadElement);
      expect(result.valid).toBe(true);
    });

    test("should return correct error message", () => {
      const message = validators.fileExtensionIsNot.getDefaultMessage(
        { extensions: ["exe", "bat"] },
        fileUploadElement,
        mockT
      );
      expect(message).toBe("errors.file_extension_must_not_be");
    });
  });
  // Relative date bounds resolve against the day the answer is given, and unlike the fixed bounds
  // above they are inclusive - "3 days before" still allows that day itself.
  describe("relative date bounds", () => {
    // 2026-03-09 is a Monday; the preceding Saturday and Sunday are 03-07 and 03-08.
    const referenceMonday = new Date(2026, 2, 9, 12, 0, 0);

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(referenceMonday);
      // These suites run in the node project, where there is no window and the validators would
      // apply their server-side timezone grace. Stub one in so the strict client behaviour is
      // what gets asserted; the grace itself has its own suite below.
      vi.stubGlobal("window", {});
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    const relative = (
      amount: number,
      direction: "before" | "after",
      unit: "calendarDays" | "workingDays" = "calendarDays"
    ) => ({ amount, unit, direction });

    describe("isLaterThan", () => {
      test("accepts the boundary day itself", () => {
        const result = validators.isLaterThan.check(
          "2026-03-06",
          { relative: relative(3, "before") },
          {} as TSurveyElement
        );
        expect(result.valid).toBe(true);
      });

      test("rejects a day before the boundary", () => {
        const result = validators.isLaterThan.check(
          "2026-03-05",
          { relative: relative(3, "before") },
          {} as TSurveyElement
        );
        expect(result.valid).toBe(false);
      });

      test("counts working days over the weekend", () => {
        // 3 working days before Monday is the previous Wednesday, so Thursday passes and
        // Tuesday does not.
        const element = {} as TSurveyElement;
        const params = { relative: relative(3, "before", "workingDays") };
        expect(validators.isLaterThan.check("2026-03-05", params, element).valid).toBe(true);
        expect(validators.isLaterThan.check("2026-03-03", params, element).valid).toBe(false);
      });

      test("skips validation for an empty value", () => {
        const result = validators.isLaterThan.check(
          "",
          { relative: relative(3, "before") },
          {} as TSurveyElement
        );
        expect(result.valid).toBe(true);
      });

      test("reports a concrete date rather than the offset", () => {
        validators.isLaterThan.getDefaultMessage(
          { relative: relative(3, "before") },
          {} as TSurveyElement,
          mockT
        );
        expect(mockTFn).toHaveBeenLastCalledWith("errors.is_later_than", { date: "2026-03-05" });
      });
    });

    describe("relative error messages", () => {
      test("isLaterThan names the last rejected day, not the first allowed one", () => {
        // The check is >= 2026-03-06, and the copy reads "later than", so it must say 03-05.
        validators.isLaterThan.getDefaultMessage(
          { relative: relative(3, "before") },
          {} as TSurveyElement,
          mockT
        );
        expect(mockTFn).toHaveBeenLastCalledWith("errors.is_later_than", { date: "2026-03-05" });
      });

      test("isEarlierThan names the first rejected day", () => {
        validators.isEarlierThan.getDefaultMessage(
          { relative: relative(4, "after") },
          {} as TSurveyElement,
          mockT
        );
        expect(mockTFn).toHaveBeenLastCalledWith("errors.is_earlier_than", { date: "2026-03-14" });
      });
    });

    describe("isEarlierThan", () => {
      test("accepts the boundary day itself", () => {
        const result = validators.isEarlierThan.check(
          "2026-03-13",
          { relative: relative(4, "after") },
          {} as TSurveyElement
        );
        expect(result.valid).toBe(true);
      });

      test("rejects a day past the boundary", () => {
        const result = validators.isEarlierThan.check(
          "2026-03-14",
          { relative: relative(4, "after") },
          {} as TSurveyElement
        );
        expect(result.valid).toBe(false);
      });
    });

    describe("isBetween", () => {
      const params = {
        relativeStart: relative(3, "before"),
        relativeEnd: relative(4, "after"),
      };

      test("accepts both boundary days and everything between", () => {
        const element = {} as TSurveyElement;
        expect(validators.isBetween.check("2026-03-06", params, element).valid).toBe(true);
        expect(validators.isBetween.check("2026-03-09", params, element).valid).toBe(true);
        expect(validators.isBetween.check("2026-03-13", params, element).valid).toBe(true);
      });

      test("rejects dates outside the window", () => {
        const element = {} as TSurveyElement;
        expect(validators.isBetween.check("2026-03-05", params, element).valid).toBe(false);
        expect(validators.isBetween.check("2026-03-14", params, element).valid).toBe(false);
      });

      test("reports both resolved dates", () => {
        validators.isBetween.getDefaultMessage(params, {} as TSurveyElement, mockT);
        expect(mockTFn).toHaveBeenLastCalledWith("errors.is_between", {
          startDate: "2026-03-06",
          endDate: "2026-03-13",
        });
      });
    });

    describe("isNotBetween", () => {
      const params = {
        relativeStart: relative(3, "before"),
        relativeEnd: relative(4, "after"),
      };

      test("rejects the boundary days because the excluded window is inclusive", () => {
        const element = {} as TSurveyElement;
        expect(validators.isNotBetween.check("2026-03-06", params, element).valid).toBe(false);
        expect(validators.isNotBetween.check("2026-03-13", params, element).valid).toBe(false);
      });

      test("stays looser than the client on the server, where the grace shrinks the hole", () => {
        // Widening an excluded window would reject days the browser accepted, making the server
        // stricter than the picker rather than more forgiving.
        const element = {} as TSurveyElement;

        expect(validators.isNotBetween.check("2026-03-05", params, element).valid).toBe(true);
        expect(validators.isNotBetween.check("2026-03-14", params, element).valid).toBe(true);

        vi.stubGlobal("window", undefined);

        expect(validators.isNotBetween.check("2026-03-05", params, element).valid).toBe(true);
        expect(validators.isNotBetween.check("2026-03-14", params, element).valid).toBe(true);
        // The boundary days themselves stay excluded either way.
        expect(validators.isNotBetween.check("2026-03-09", params, element).valid).toBe(false);
      });

      test("accepts dates strictly outside the window", () => {
        const element = {} as TSurveyElement;
        expect(validators.isNotBetween.check("2026-03-05", params, element).valid).toBe(true);
        expect(validators.isNotBetween.check("2026-03-14", params, element).valid).toBe(true);
      });
    });

    describe("server-side timezone grace", () => {
      // On the server there is no window, and the respondent's clock may be up to a day ahead of
      // or behind it, so the window widens by one day on each side.
      test("widens the window by one day on each side when there is no window global", () => {
        const params = {
          relativeStart: relative(3, "before"),
          relativeEnd: relative(4, "after"),
        };
        const element = {} as TSurveyElement;

        // Strict in the browser.
        expect(validators.isBetween.check("2026-03-05", params, element).valid).toBe(false);
        expect(validators.isBetween.check("2026-03-14", params, element).valid).toBe(false);

        vi.stubGlobal("window", undefined);

        expect(validators.isBetween.check("2026-03-05", params, element).valid).toBe(true);
        expect(validators.isBetween.check("2026-03-14", params, element).valid).toBe(true);
        // Two days out is still rejected - the grace is one day, not an open door.
        expect(validators.isBetween.check("2026-03-04", params, element).valid).toBe(false);
        expect(validators.isBetween.check("2026-03-15", params, element).valid).toBe(false);
      });

      test("quotes the strict window in the error message, not the graced one", () => {
        const params = {
          relativeStart: relative(3, "before"),
          relativeEnd: relative(4, "after"),
        };

        vi.stubGlobal("window", undefined);

        validators.isBetween.getDefaultMessage(params, {} as TSurveyElement, mockT);
        expect(mockTFn).toHaveBeenLastCalledWith("errors.is_between", {
          startDate: "2026-03-06",
          endDate: "2026-03-13",
        });
      });

      test("widens a future-only window outwards rather than closing it in", () => {
        // Both bounds run "after" the response date, so the grace must follow the role of each
        // bound (lower moves earlier, upper moves later) rather than its direction.
        const params = {
          relativeStart: relative(2, "after"),
          relativeEnd: relative(5, "after"),
        };
        const element = {} as TSurveyElement;

        vi.stubGlobal("window", undefined);

        expect(validators.isBetween.check("2026-03-10", params, element).valid).toBe(true);
        expect(validators.isBetween.check("2026-03-15", params, element).valid).toBe(true);
        expect(validators.isBetween.check("2026-03-09", params, element).valid).toBe(false);
        expect(validators.isBetween.check("2026-03-16", params, element).valid).toBe(false);
      });

      test("quotes the strict excluded window for isNotBetween, not the shrunken one", () => {
        const params = {
          relativeStart: relative(3, "before"),
          relativeEnd: relative(4, "after"),
        };

        vi.stubGlobal("window", undefined);

        validators.isNotBetween.getDefaultMessage(params, {} as TSurveyElement, mockT);
        expect(mockTFn).toHaveBeenLastCalledWith("errors.is_not_between", {
          startDate: "2026-03-06",
          endDate: "2026-03-13",
        });
      });

      test("keeps pace with a working-day upper bound the picker offered from one day ahead", () => {
        // Server clock: Thursday 2026-03-05. A respondent at UTC+13 is already on Friday, whose
        // picker allows up to Friday + 1 working day = Monday 03-09. Shifting the resolved Friday
        // bound by one calendar day would only reach Saturday and reject that Monday.
        vi.setSystemTime(new Date(2026, 2, 5, 12, 0, 0));
        vi.stubGlobal("window", undefined);
        const params = { relative: relative(1, "after", "workingDays") };
        const element = {} as TSurveyElement;

        expect(validators.isEarlierThan.check("2026-03-09", params, element).valid).toBe(true);
        expect(validators.isEarlierThan.check("2026-03-10", params, element).valid).toBe(false);
      });

      test("keeps pace with a working-day lower bound the picker offered from one day behind", () => {
        // Server clock: Tuesday 2026-03-10. A respondent at UTC-11 is still on Monday, whose picker
        // allows from Monday - 1 working day = Friday 03-06.
        vi.setSystemTime(new Date(2026, 2, 10, 12, 0, 0));
        vi.stubGlobal("window", undefined);
        const params = { relative: relative(1, "before", "workingDays") };
        const element = {} as TSurveyElement;

        expect(validators.isLaterThan.check("2026-03-06", params, element).valid).toBe(true);
        expect(validators.isLaterThan.check("2026-03-05", params, element).valid).toBe(false);
      });
    });
  });
});
