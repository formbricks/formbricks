import { describe, expect, test, vi } from "vitest";
import { UNKNOWN_DATA as auditLogsUnknownData } from "@/modules/ee/audit-logs/types/audit-log";

const mocks = vi.hoisted(() => ({
  queueAuditEvent: vi.fn(),
  evaluateResponseQuotas: vi.fn(),
  loadQuotaEvaluationContext: vi.fn(),
  getApiKeyKnowledgeGraphScopes: vi.fn(),
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/modules/ee/quotas/lib/evaluation-service", () => ({
  evaluateResponseQuotas: mocks.evaluateResponseQuotas,
  loadQuotaEvaluationContext: mocks.loadQuotaEvaluationContext,
}));
vi.mock("@/modules/ee/knowledge-graphs/lib/api-key-scopes", () => ({
  getApiKeyKnowledgeGraphScopes: mocks.getApiKeyKnowledgeGraphScopes,
}));

describe("API boundary modules", () => {
  test("audit-logs-api re-exports the handler entry point", async () => {
    const { queueAuditEvent } = await import("./audit-logs-api");
    expect(queueAuditEvent).toBe(mocks.queueAuditEvent);
  });

  test("audit-logs-contract re-exports the fallback constant", async () => {
    const { UNKNOWN_DATA } = await import("./audit-logs-contract");
    expect(UNKNOWN_DATA).toBe(auditLogsUnknownData);
  });

  test("quotas-api re-exports the quota evaluation entry points", async () => {
    const { evaluateResponseQuotas, loadQuotaEvaluationContext } = await import("./quotas-api");
    expect(evaluateResponseQuotas).toBe(mocks.evaluateResponseQuotas);
    expect(loadQuotaEvaluationContext).toBe(mocks.loadQuotaEvaluationContext);
  });

  test("knowledge-graphs-api re-exports the API-key scope builder", async () => {
    const { getApiKeyKnowledgeGraphScopes } = await import("./knowledge-graphs-api");
    expect(getApiKeyKnowledgeGraphScopes).toBe(mocks.getApiKeyKnowledgeGraphScopes);
  });
});
