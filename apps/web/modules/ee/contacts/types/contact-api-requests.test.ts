import { describe, expect, test, vi } from "vitest";
import { ZodError } from "zod";
import {
  ZContactResponse,
  getContactBulkUploadRequestSchema,
  getContactCreateRequestSchema,
  validateIdentityAttribute,
  validateUniqueAttributeKeys,
} from "./contact-api-requests";

const ZEmailBulkUploadRequest = getContactBulkUploadRequestSchema("email");
const ZEmailCreateRequest = getContactCreateRequestSchema("email");

describe("getContactBulkUploadRequestSchema (email directory)", () => {
  test("should validate valid bulk upload request", () => {
    const validRequest = {
      workspaceId: "cld1234567890abcdef123456",
      contacts: [
        {
          attributes: [
            {
              attributeKey: {
                key: "email",
                name: "Email",
              },
              value: "test@example.com",
            },
          ],
        },
      ],
    };
    const result = ZEmailBulkUploadRequest.parse(validRequest);
    expect(result).toEqual(validRequest);
  });

  test("should reject request without email attribute", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      contacts: [
        {
          attributes: [
            {
              attributeKey: {
                key: "firstName",
                name: "First Name",
              },
              value: "John",
            },
          ],
        },
      ],
    };
    expect(() => ZEmailBulkUploadRequest.parse(invalidRequest)).toThrow(ZodError);
  });

  test("should reject request with empty email value", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      contacts: [
        {
          attributes: [
            {
              attributeKey: {
                key: "email",
                name: "Email",
              },
              value: "",
            },
          ],
        },
      ],
    };
    expect(() => ZEmailBulkUploadRequest.parse(invalidRequest)).toThrow(ZodError);
  });

  test("should reject request with invalid email format", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      contacts: [
        {
          attributes: [
            {
              attributeKey: {
                key: "email",
                name: "Email",
              },
              value: "invalid-email",
            },
          ],
        },
      ],
    };
    expect(() => ZEmailBulkUploadRequest.parse(invalidRequest)).toThrow(ZodError);
  });

  test("should reject request with duplicate emails across contacts", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      contacts: [
        {
          attributes: [
            {
              attributeKey: {
                key: "email",
                name: "Email",
              },
              value: "test@example.com",
            },
          ],
        },
        {
          attributes: [
            {
              attributeKey: {
                key: "email",
                name: "Email",
              },
              value: "test@example.com",
            },
          ],
        },
      ],
    };
    expect(() => ZEmailBulkUploadRequest.parse(invalidRequest)).toThrow(ZodError);
  });

  test("should reject request with duplicate userIds across contacts", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      contacts: [
        {
          attributes: [
            {
              attributeKey: {
                key: "email",
                name: "Email",
              },
              value: "test1@example.com",
            },
            {
              attributeKey: {
                key: "userId",
                name: "User ID",
              },
              value: "user123",
            },
          ],
        },
        {
          attributes: [
            {
              attributeKey: {
                key: "email",
                name: "Email",
              },
              value: "test2@example.com",
            },
            {
              attributeKey: {
                key: "userId",
                name: "User ID",
              },
              value: "user123",
            },
          ],
        },
      ],
    };
    expect(() => ZEmailBulkUploadRequest.parse(invalidRequest)).toThrow(ZodError);
  });

  test("should reject request with duplicate attribute keys within same contact", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      contacts: [
        {
          attributes: [
            {
              attributeKey: {
                key: "email",
                name: "Email",
              },
              value: "test@example.com",
            },
            {
              attributeKey: {
                key: "email",
                name: "Email Duplicate",
              },
              value: "test2@example.com",
            },
          ],
        },
      ],
    };
    expect(() => ZEmailBulkUploadRequest.parse(invalidRequest)).toThrow(ZodError);
  });

  test("should reject request exceeding 250 contacts", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      contacts: Array.from({ length: 251 }, (_, i) => ({
        attributes: [
          {
            attributeKey: {
              key: "email",
              name: "Email",
            },
            value: `test${i}@example.com`,
          },
        ],
      })),
    };
    expect(() => ZEmailBulkUploadRequest.parse(invalidRequest)).toThrow(ZodError);
  });
});

describe("getContactCreateRequestSchema (email directory)", () => {
  test("should validate valid create request with simplified flat attributes", () => {
    const validRequest = {
      workspaceId: "cld1234567890abcdef123456",
      attributes: {
        email: "test@example.com",
        firstName: "John",
        lastName: "Doe",
      },
    };
    const result = ZEmailCreateRequest.parse(validRequest);
    expect(result).toEqual(validRequest);
  });

  test("should validate create request with only email attribute", () => {
    const validRequest = {
      workspaceId: "cld1234567890abcdef123456",
      attributes: {
        email: "test@example.com",
      },
    };
    const result = ZEmailCreateRequest.parse(validRequest);
    expect(result).toEqual(validRequest);
  });

  test("should reject create request without email attribute", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      attributes: {
        firstName: "John",
        lastName: "Doe",
      },
    };
    expect(() => ZEmailCreateRequest.parse(invalidRequest)).toThrow(ZodError);
  });

  test("should reject create request with invalid email format", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      attributes: {
        email: "invalid-email",
        firstName: "John",
      },
    };
    expect(() => ZEmailCreateRequest.parse(invalidRequest)).toThrow(ZodError);
  });

  test("should reject create request with empty email", () => {
    const invalidRequest = {
      workspaceId: "cld1234567890abcdef123456",
      attributes: {
        email: "",
        firstName: "John",
      },
    };
    expect(() => ZEmailCreateRequest.parse(invalidRequest)).toThrow(ZodError);
  });

  test("should reject create request with invalid workspaceId", () => {
    const invalidRequest = {
      workspaceId: "",
      attributes: {
        email: "test@example.com",
      },
    };
    expect(() => ZEmailCreateRequest.parse(invalidRequest)).toThrow(ZodError);
  });
});

describe("ZContactResponse", () => {
  test("should validate valid contact response with flat string attributes", () => {
    const validResponse = {
      id: "cld1234567890abcdef123456",
      createdAt: new Date(),
      workspaceId: "cld1234567890abcdef123456",
      attributes: {
        email: "test@example.com",
        firstName: "John",
        lastName: "Doe",
      },
    };
    const result = ZContactResponse.parse(validResponse);
    expect(result).toEqual(validResponse);
  });

  test("should validate contact response with only email attribute", () => {
    const validResponse = {
      id: "cld1234567890abcdef123456",
      createdAt: new Date(),
      workspaceId: "cld1234567890abcdef123456",
      attributes: {
        email: "test@example.com",
      },
    };
    const result = ZContactResponse.parse(validResponse);
    expect(result).toEqual(validResponse);
  });

  test("should reject contact response with null attribute values", () => {
    const invalidResponse = {
      id: "cld1234567890abcdef123456",
      createdAt: new Date(),
      workspaceId: "cld1234567890abcdef123456",
      attributes: {
        email: "test@example.com",
        firstName: "John",
        lastName: null,
      },
    };
    expect(() => ZContactResponse.parse(invalidResponse)).toThrow(ZodError);
  });

  test("should reject contact response with invalid id format", () => {
    const invalidResponse = {
      id: "invalid-id",
      createdAt: new Date(),
      workspaceId: "cld1234567890abcdef123456",
      attributes: {
        email: "test@example.com",
      },
    };
    expect(() => ZContactResponse.parse(invalidResponse)).toThrow(ZodError);
  });

  test("should reject contact response with invalid workspaceId format", () => {
    const invalidResponse = {
      id: "cld1234567890abcdef123456",
      createdAt: new Date(),
      workspaceId: "",
      attributes: {
        email: "test@example.com",
      },
    };
    expect(() => ZContactResponse.parse(invalidResponse)).toThrow(ZodError);
  });
});

describe("validateIdentityAttribute", () => {
  test("should validate email attribute successfully", () => {
    const attributes = [
      {
        attributeKey: {
          key: "email",
          name: "Email",
        },
        value: "test@example.com",
      },
    ];
    const mockCtx = {
      addIssue: () => {},
    } as unknown as Parameters<typeof validateIdentityAttribute>[1];
    const result = validateIdentityAttribute(attributes, mockCtx, "email");
    expect(result.isValid).toBe(true);
    expect(result.identityAttr).toEqual(attributes[0]);
  });

  test("should fail validation when email attribute is missing", () => {
    const attributes = [
      {
        attributeKey: {
          key: "firstName",
          name: "First Name",
        },
        value: "John",
      },
    ];
    const mockCtx = {
      addIssue: () => {},
    } as unknown as Parameters<typeof validateIdentityAttribute>[1];
    const result = validateIdentityAttribute(attributes, mockCtx, "email");
    expect(result.isValid).toBe(false);
    expect(result.identityAttr).toBeUndefined();
  });

  test("should fail validation when email value is empty", () => {
    const attributes = [
      {
        attributeKey: {
          key: "email",
          name: "Email",
        },
        value: "",
      },
    ];
    const mockCtx = {
      addIssue: () => {},
    } as unknown as Parameters<typeof validateIdentityAttribute>[1];
    const result = validateIdentityAttribute(attributes, mockCtx, "email");
    expect(result.isValid).toBe(false);
  });

  test("should fail validation when email format is invalid", () => {
    const attributes = [
      {
        attributeKey: {
          key: "email",
          name: "Email",
        },
        value: "invalid-email",
      },
    ];
    const mockCtx = {
      addIssue: () => {},
    } as unknown as Parameters<typeof validateIdentityAttribute>[1];
    const result = validateIdentityAttribute(attributes, mockCtx, "email");
    expect(result.isValid).toBe(false);
  });

  test("should include contact index in error messages when provided", () => {
    const attributes = [
      {
        attributeKey: {
          key: "firstName",
          name: "First Name",
        },
        value: "John",
      },
    ];
    const mockCtx = {
      addIssue: () => {},
    } as unknown as Parameters<typeof validateIdentityAttribute>[1];
    const result = validateIdentityAttribute(attributes, mockCtx, "email", 5);
    expect(result.isValid).toBe(false);
  });
});

describe("validateUniqueAttributeKeys", () => {
  test("should pass validation for unique attribute keys", () => {
    const attributes = [
      {
        attributeKey: {
          key: "email",
          name: "Email",
        },
        value: "test@example.com",
      },
      {
        attributeKey: {
          key: "firstName",
          name: "First Name",
        },
        value: "John",
      },
    ];
    const mockCtx = {
      addIssue: vi.fn(),
    } as unknown as Parameters<typeof validateUniqueAttributeKeys>[1];
    validateUniqueAttributeKeys(attributes, mockCtx);
    expect(mockCtx.addIssue).not.toHaveBeenCalled();
  });

  test("should fail validation for duplicate attribute keys", () => {
    const attributes = [
      {
        attributeKey: {
          key: "email",
          name: "Email",
        },
        value: "test@example.com",
      },
      {
        attributeKey: {
          key: "email",
          name: "Email Duplicate",
        },
        value: "test2@example.com",
      },
    ];
    let issueAdded = false;
    const mockCtx = {
      addIssue: () => {
        issueAdded = true;
      },
    } as unknown as Parameters<typeof validateUniqueAttributeKeys>[1];
    validateUniqueAttributeKeys(attributes, mockCtx);
    expect(issueAdded).toBe(true);
  });

  test("should include contact index in error messages when provided", () => {
    const attributes = [
      {
        attributeKey: {
          key: "email",
          name: "Email",
        },
        value: "test@example.com",
      },
      {
        attributeKey: {
          key: "email",
          name: "Email Duplicate",
        },
        value: "test2@example.com",
      },
    ];
    let issueAdded = false;
    const mockCtx = {
      addIssue: () => {
        issueAdded = true;
      },
    } as unknown as Parameters<typeof validateUniqueAttributeKeys>[1];
    validateUniqueAttributeKeys(attributes, mockCtx, 3);
    expect(issueAdded).toBe(true);
  });
});
