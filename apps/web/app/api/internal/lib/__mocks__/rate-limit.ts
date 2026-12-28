import type { applyRateLimit } from "@/modules/core/rate-limit/helpers";

// These route tests check which limits were charged and stub success with a resolved void promise.
export type TApplyRateLimitStub = (...args: Parameters<typeof applyRateLimit>) => Promise<void>;
