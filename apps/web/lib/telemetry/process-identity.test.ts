import { describe, expect, test } from "vitest";
import { getProcessIdentityAttributes, getProcessRole, setProcessRole } from "./process-identity";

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

describe("getProcessRole", () => {
  test("is web until the process declares itself the API server", () => {
    expect(getProcessRole()).toBe("web");
    setProcessRole("api");
    expect(getProcessRole()).toBe("api");
    setProcessRole("web");
  });
});
