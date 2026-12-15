import "server-only";
import { env } from "@/lib/env";

// The prefix only selects the protocol. A live answer from staging is still required.
export const getDevelopmentKey = (): string | undefined => {
  const key = env.ENTERPRISE_LICENSE_KEY?.trim();
  return key?.startsWith("dev_") ? key : undefined;
};
