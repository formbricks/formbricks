import { expect, test, vi } from "vitest";
import { getMcpCredentialForActor, getMcpGrantForActor, withAuthorizationSurface } from "./context";

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("./metrics", () => ({ recordAuthorizationChecksPerRequest: vi.fn() }));

const credential = { id: "verified-connection", userId: "request-user" };
const actor = { type: "user", id: credential.userId };

test("All access retains trusted OAuth identity without imposing generic selected-workspace reach", async () => {
  await withAuthorizationSurface(
    "mcp",
    () =>
      withAuthorizationSurface("api_v3", () => {
        expect(getMcpCredentialForActor(actor)).toEqual(credential);
        expect(getMcpGrantForActor(actor)).toBeNull();
        expect(getMcpCredentialForActor({ type: "user", id: "recipient" })).toBeNull();
        expect(getMcpCredentialForActor({ type: "apiKey", id: actor.id })).toBeNull();
      }),
    { mcpCredential: credential }
  );
  expect(getMcpCredentialForActor(actor)).toBeNull();
});

test("limited reach preserves both boundaries through nested operation wrappers", async () => {
  await withAuthorizationSurface(
    "mcp",
    () =>
      withAuthorizationSurface("api_v3", () => {
        expect(getMcpCredentialForActor(actor)).toEqual(credential);
        expect(getMcpGrantForActor(actor)).toEqual(credential);
      }),
    { mcpCredential: credential, mcpGrant: credential }
  );
});

test.each(["mcpGrant", "mcpCredential"] as const)(
  "%s cannot change its connection or user in a nested boundary",
  async (key) => {
    for (const changed of [
      { ...credential, id: "another-connection" },
      { ...credential, userId: "another-user" },
    ]) {
      await expect(
        withAuthorizationSurface(
          "mcp",
          () => withAuthorizationSurface("mcp", () => "leaked", { [key]: changed }),
          { [key]: credential }
        )
      ).rejects.toThrow("outermost");
    }
  }
);

test.each(["mcpGrant", "mcpCredential"] as const)(
  "%s cannot be introduced after the request boundary",
  async (key) => {
    await expect(
      withAuthorizationSurface("mcp", () =>
        withAuthorizationSurface("mcp", () => "leaked", { [key]: credential })
      )
    ).rejects.toThrow("outermost");
    await expect(withAuthorizationSurface("api_v3", () => "leaked", { [key]: credential })).rejects.toThrow(
      "MCP authorization surface"
    );
  }
);

test("generic reach and named graph identity must identify the same connection and user", async () => {
  for (const changed of [
    { ...credential, id: "another-connection" },
    { ...credential, userId: "another-user" },
  ]) {
    await expect(
      withAuthorizationSurface("mcp", () => "leaked", { mcpGrant: changed, mcpCredential: credential })
    ).rejects.toThrow("must match");
  }
});

test("concurrent OAuth requests never exchange credential identities", async () => {
  const second = { id: "second-connection", userId: "second-user" };
  const observed = await Promise.all(
    [credential, second].map((current) =>
      withAuthorizationSurface(
        "mcp",
        async () => {
          await Promise.resolve();
          return getMcpCredentialForActor({ type: "user", id: current.userId });
        },
        { mcpCredential: current }
      )
    )
  );
  expect(observed).toEqual([credential, second]);
});
