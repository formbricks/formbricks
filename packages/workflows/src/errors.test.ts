import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { ZCreateWorkflowInput } from "./contracts/inputs";
import {
  WorkflowConflictError,
  type WorkflowInvalidParam,
  isUniqueConstraintViolation,
  toProblemResponse,
} from "./errors";
import type { WorkflowsLogger } from "./services/ports";
import { ZWorkflowConditionGroup, ZWorkflowConditionValue } from "./types/conditions/base";

const makeLogger = (): WorkflowsLogger => ({ warn: vi.fn(), error: vi.fn() });

interface ProblemCtx {
  requestId: string;
  instance: string;
  logger: WorkflowsLogger;
}

const makeCtx = (logger: WorkflowsLogger): ProblemCtx => ({
  requestId: "req_1",
  instance: "https://app.formbricks.com",
  logger,
});

const readJson = async <T>(res: Response): Promise<T> => (await res.json()) as T;

describe("isUniqueConstraintViolation", () => {
  test("matches a P2002-shaped error and nothing else", () => {
    expect(isUniqueConstraintViolation({ code: "P2002" })).toBe(true);
    expect(isUniqueConstraintViolation(new Error("boom"))).toBe(false);
    expect(isUniqueConstraintViolation({ code: "P2003" })).toBe(false);
    expect(isUniqueConstraintViolation(null)).toBe(false);
    expect(isUniqueConstraintViolation("P2002")).toBe(false);
  });
});

describe("toProblemResponse", () => {
  test("maps a raw Prisma P2002 to a 409 conflict logged as a warning", async () => {
    const logger = makeLogger();
    const error = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });

    const res = toProblemResponse(error, makeCtx(logger));

    expect(res.status).toBe(409);
    expect(res.headers.get("Content-Type")).toBe("application/problem+json");
    const body = await readJson<{ code: string; detail: string; status: number }>(res);
    expect(body.code).toBe("conflict");
    expect(body.detail).toBe("A conflicting workflow write happened at the same time. Please retry.");
    expect(body.status).toBe(409);
    expect(logger.warn).toHaveBeenCalledWith(
      { statusCode: 409, code: "conflict" },
      "Workflow unique constraint conflict"
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("maps a ZodError to a 400 with invalid_params", async () => {
    const logger = makeLogger();
    const parsed = z.string().safeParse(123);
    if (parsed.success) throw new Error("expected the parse to fail");

    const res = toProblemResponse(parsed.error, makeCtx(logger));

    expect(res.status).toBe(400);
    const body = await readJson<{ code: string; invalid_params: unknown[] }>(res);
    expect(body.code).toBe("bad_request");
    expect(Array.isArray(body.invalid_params)).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
  });

  test("reports the inner fields of malformed conditions, choice values and email recipients", async () => {
    const left = { path: "response.q1" };
    const condition = {
      id: "root",
      connector: "and",
      conditions: [
        { id: "first", left, operator: "private-marker" },
        {
          id: "group",
          connector: "or",
          conditions: [{ id: "nested", left, operator: "equals", right: { choiceIds: [42] } }],
        },
      ],
    };
    const parsed = ZCreateWorkflowInput.safeParse({
      workspaceId: "clseedworkspace000000000",
      name: "Draft",
      definition: {
        trigger: null,
        entryNodeId: null,
        nodes: [
          { id: "check", type: "if_else", config: { condition } },
          {
            id: "mail",
            type: "action",
            actionType: "send_email",
            config: {
              to: { type: "variable", ref: 42 },
              from: "sender@example.com",
              replyTo: [],
              subject: "Test",
              body: "Test",
              attachResponseData: false,
            },
          },
        ],
      },
    });
    if (parsed.success) throw new Error("expected the parse to fail");

    const res = toProblemResponse(parsed.error, makeCtx(makeLogger()));
    const { invalid_params } = await readJson<{ invalid_params: WorkflowInvalidParam[] }>(res);

    expect(res.status).toBe(400);
    expect(invalid_params.map(({ name }) => name)).toEqual([
      "definition.nodes.0.config.condition.conditions.0.operator",
      "definition.nodes.0.config.condition.conditions.1.conditions.0.right.choiceIds.0",
      "definition.nodes.1.config.to.ref",
    ]);
    expect(invalid_params[0].reason).toContain("equals");
    expect(invalid_params[1].reason).toContain("expected string");
    expect(invalid_params[2].reason).toContain("expected string");
    expect(invalid_params.map(({ reason }) => reason).join(" ")).not.toMatch(/private-marker|42/);
  });

  test("breaks depth ties using the fields the condition group and Variable supplied", async () => {
    const parsed = ZWorkflowConditionGroup.safeParse({
      id: "root",
      connector: "and",
      conditions: [
        { id: "nested", connector: "xor", conditions: {} },
        { id: "leaf", left: { path: "response.q1" }, operator: "equals", right: { path: 42, fallback: 42 } },
        {
          id: "choice",
          left: { path: "response.q1" },
          operator: "equals",
          right: { choiceIds: 42, "private-key": 1 },
        },
      ],
    });
    if (parsed.success) throw new Error("expected the parse to fail");

    const res = toProblemResponse(parsed.error, makeCtx(makeLogger()));
    const { invalid_params } = await readJson<{ invalid_params: WorkflowInvalidParam[] }>(res);
    expect(invalid_params.map(({ name }) => name)).toEqual([
      "conditions.0.connector",
      "conditions.0.conditions",
      "conditions.1.right.path",
      "conditions.1.right.fallback",
      "conditions.2.right.choiceIds",
      "conditions.2.right",
    ]);
    expect(invalid_params.at(-1)?.reason).not.toContain("private-key");
  });

  test("caps expanded choice errors in both the response and the warning", async () => {
    const parsed = ZWorkflowConditionValue.safeParse({ choiceIds: Array.from({ length: 51 }, () => 42) });
    if (parsed.success) throw new Error("expected the parse to fail");
    const logger = makeLogger();

    const res = toProblemResponse(parsed.error, makeCtx(logger));
    const { invalid_params } = await readJson<{ invalid_params: WorkflowInvalidParam[] }>(res);
    expect(invalid_params).toHaveLength(50);
    expect(invalid_params[48].name).toBe("choiceIds.48");
    expect(invalid_params[49].reason).toContain("2 further problems");
    expect(logger.warn).toHaveBeenCalledWith(
      { statusCode: 400, invalidParams: invalid_params },
      expect.any(String)
    );
  });

  test("uses a known WorkflowApiError's own status and message", async () => {
    const logger = makeLogger();

    const res = toProblemResponse(new WorkflowConflictError("Custom conflict"), makeCtx(logger));

    expect(res.status).toBe(409);
    const body = await readJson<{ code: string; detail: string }>(res);
    expect(body.code).toBe("conflict");
    expect(body.detail).toBe("Custom conflict");
    expect(logger.warn).toHaveBeenCalled();
  });

  test("falls through to a generic 500 for an unmapped error, logged as an error", async () => {
    const logger = makeLogger();

    const res = toProblemResponse(new Error("kaboom"), makeCtx(logger));

    expect(res.status).toBe(500);
    const body = await readJson<{ code: string; detail: string }>(res);
    expect(body.code).toBe("internal_server_error");
    expect(body.detail).toBe("An unexpected error occurred.");
    expect(logger.error).toHaveBeenCalled();
  });
});
