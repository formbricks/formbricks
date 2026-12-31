import { describe, expect, test } from "vitest";
import { getProcessIdentityAttributes } from "./process-identity";

describe("getProcessIdentityAttributes", () => {
  test("names the role and gives each process start its own instance id", () => {
    const web = getProcessIdentityAttributes("web");
    const api = getProcessIdentityAttributes("api");

    expect(web["formbricks.process.role"]).toBe("web");
    expect(api["formbricks.process.role"]).toBe("api");
    expect(web["service.instance.id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(api["service.instance.id"]).not.toBe(web["service.instance.id"]);
  });

  test("does not set service.name, which every process shares", () => {
    expect(Object.keys(getProcessIdentityAttributes("api"))).toEqual([
      "service.instance.id",
      "formbricks.process.role",
    ]);
  });
});
