import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { hungFetch, shortenFetchDeadlines } from "@/lib/utils/fetch-deadline-test-utils";
import { validateInputs } from "@/lib/utils/validate";
import {
  BREVO_REQUEST_TIMEOUT_MS,
  createBrevoCustomer,
  deleteBrevoCustomerByEmail,
  updateBrevoCustomer,
} from "./brevo";

vi.mock("@/lib/constants", () => ({
  BREVO_API_KEY: "mock_api_key",
  BREVO_LIST_ID: "123",
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

global.fetch = vi.fn();

describe("createBrevoCustomer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("should return early if BREVO_API_KEY is not defined", async () => {
    vi.doMock("@/lib/constants", () => ({
      BREVO_API_KEY: undefined,
      BREVO_LIST_ID: "123",
    }));

    const { createBrevoCustomer: createCustomer } = await import("./brevo");

    const result = await createCustomer({ id: "123", email: "test@example.com" });

    expect(result).toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(validateInputs).not.toHaveBeenCalled();
  });

  test("should log an error if fetch fails", async () => {
    const loggerSpy = vi.spyOn(logger, "error");

    vi.mocked(global.fetch).mockRejectedValueOnce(new Error("Fetch failed"));

    await createBrevoCustomer({ id: "123", email: "test@example.com" });

    expect(validateInputs).toHaveBeenCalled();
    expect(loggerSpy).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "Error" }),
      "Error sending user to Brevo"
    );
  });

  test("should log the error response if fetch status is not 201", async () => {
    const loggerSpy = vi.spyOn(logger, "error");

    vi.mocked(global.fetch).mockResolvedValueOnce(
      new global.Response("Bad Request", { status: 400, statusText: "Bad Request" })
    );

    await createBrevoCustomer({ id: "123", email: "test@example.com" });

    expect(validateInputs).toHaveBeenCalled();
    expect(loggerSpy).toHaveBeenCalledWith({ errorText: "Bad Request" }, "Error sending user to Brevo");
  });
});

describe("updateBrevoCustomer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("should return early if BREVO_API_KEY is not defined", async () => {
    vi.doMock("@/lib/constants", () => ({
      BREVO_API_KEY: undefined,
      BREVO_LIST_ID: "123",
    }));

    const { updateBrevoCustomer: updateCustomer } = await import("./brevo"); // Re-import to get the mocked version

    const result = await updateCustomer({ id: "user123", email: "test@example.com" });

    expect(result).toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(validateInputs).not.toHaveBeenCalled();
  });

  test("should log an error if fetch fails", async () => {
    const loggerSpy = vi.spyOn(logger, "error");

    vi.mocked(global.fetch).mockRejectedValueOnce(new Error("Fetch failed"));

    await updateBrevoCustomer({ id: "user123", email: "test@example.com" });

    expect(validateInputs).toHaveBeenCalled();
    expect(loggerSpy).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "Error" }),
      "Error updating user in Brevo"
    );
  });

  test("should log the error response if fetch status is not 204", async () => {
    const loggerSpy = vi.spyOn(logger, "error");

    vi.mocked(global.fetch).mockResolvedValueOnce(
      new global.Response("Bad Request", { status: 400, statusText: "Bad Request" })
    );

    await updateBrevoCustomer({ id: "user123", email: "test@example.com" });

    expect(validateInputs).toHaveBeenCalled();
    expect(loggerSpy).toHaveBeenCalledWith({ errorText: "Bad Request" }, "Error updating user in Brevo");
  });

  test("should successfully update a Brevo customer", async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce(new global.Response(null, { status: 204 }));

    await updateBrevoCustomer({ id: "user123", email: "test@example.com" });

    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.brevo.com/v3/contacts/user123?identifierType=ext_id",
      expect.objectContaining({
        method: "PUT",
        headers: {
          Accept: "application/json",
          "api-key": "mock_api_key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          attributes: { EMAIL: "test@example.com" },
        }),
      })
    );
    expect(validateInputs).toHaveBeenCalled();
  });
});

describe("deleteBrevoCustomerByEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("should return early if BREVO_API_KEY is not defined", async () => {
    vi.doMock("@/lib/constants", () => ({
      BREVO_API_KEY: undefined,
      BREVO_LIST_ID: "123",
    }));

    const { deleteBrevoCustomerByEmail: deleteCustomer } = await import("./brevo"); // Re-import to get the mocked version

    const result = await deleteCustomer({ email: "test@example.com" });

    expect(result).toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(validateInputs).not.toHaveBeenCalled();
  });

  test("should log an error if fetch fails", async () => {
    const loggerSpy = vi.spyOn(logger, "error");

    vi.mocked(global.fetch).mockRejectedValueOnce(
      new Error("Fetch failed for https://api.brevo.com/v3/contacts/test%40example.com")
    );

    await deleteBrevoCustomerByEmail({ email: "test@example.com" });

    expect(loggerSpy).toHaveBeenCalledWith(
      expect.objectContaining({ errName: "Error" }),
      "Error deleting user from Brevo"
    );
    // The request URL names the contact by email; the log keeps the error's name and frames only.
    expect(JSON.stringify(loggerSpy.mock.calls)).not.toContain("example.com");
  });

  test("should log the error response if fetch status is not 204", async () => {
    const loggerSpy = vi.spyOn(logger, "error");

    vi.mocked(global.fetch).mockResolvedValueOnce(
      new global.Response("Bad Request", { status: 400, statusText: "Bad Request" })
    );

    await deleteBrevoCustomerByEmail({ email: "test@example.com" });

    expect(loggerSpy).toHaveBeenCalledWith({ errorText: "Bad Request" }, "Error deleting user from Brevo");
  });

  test("should successfully delete a Brevo customer", async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce(new global.Response(null, { status: 204 }));

    await deleteBrevoCustomerByEmail({ email: "test@example.com" });

    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.brevo.com/v3/contacts/test%40example.com?identifierType=email_id",
      expect.objectContaining({
        method: "DELETE",
        headers: {
          Accept: "application/json",
          "api-key": "mock_api_key",
        },
      })
    );
  });
});

describe("a Brevo that never answers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    shortenFetchDeadlines();
    vi.mocked(global.fetch).mockImplementation(hungFetch());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(global.fetch).mockReset();
  });

  test.each([
    [
      "creating a contact",
      () => createBrevoCustomer({ id: "123", email: "test@example.com" }),
      "Error sending user to Brevo",
    ],
    [
      "updating a contact",
      () => updateBrevoCustomer({ id: "123", email: "test@example.com" }),
      "Error updating user in Brevo",
    ],
    [
      "deleting a contact",
      () => deleteBrevoCustomerByEmail({ email: "test@example.com" }),
      "Error deleting user from Brevo",
    ],
  ])(
    "stops %s at the deadline and logs the timeout instead of throwing",
    { timeout: 2_000 },
    async (_label, call, message) => {
      const loggerSpy = vi.spyOn(logger, "error");

      await expect(call()).resolves.toBeUndefined();

      expect(AbortSignal.timeout).toHaveBeenCalledWith(BREVO_REQUEST_TIMEOUT_MS);
      expect(loggerSpy).toHaveBeenCalledWith(expect.objectContaining({ errName: "TimeoutError" }), message);
    }
  );
});
