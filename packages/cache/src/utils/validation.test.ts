import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type { logger } from "@formbricks/logger";
import { ErrorCode } from "@/types/error";
import { validateInputs } from "./validation";

// Mock logger
vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn<typeof logger.error>(),
  },
}));

describe("@formbricks/cache validation utils", () => {
  describe("validateInputs", () => {
    const stringSchema = z.string().min(1);
    const numberSchema = z.number().positive();

    test("should return success for valid inputs", () => {
      const result = validateInputs(["test", stringSchema], [42, numberSchema]);

      expect(result).toEqual({ ok: true, data: ["test", 42] });
    });

    test("should return error for invalid first input", () => {
      const result = validateInputs(["", stringSchema]);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
    });

    test("should return error for invalid second input", () => {
      const result = validateInputs(["valid", stringSchema], [-1, numberSchema]);

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
    });

    test("should work with single input", () => {
      const result = validateInputs(["test", stringSchema]);

      expect(result).toEqual({ ok: true, data: ["test"] });
    });

    test("should work with no inputs", () => {
      const result = validateInputs();

      expect(result).toEqual({ ok: true, data: [] });
    });

    test("should return error on first failure in multiple inputs", () => {
      const result = validateInputs(
        ["", stringSchema], // This will fail
        [42, numberSchema] // This would pass but shouldn't be reached
      );

      expect(result).toEqual({ ok: false, error: { code: ErrorCode.CacheValidationError } });
    });
  });
});
