/** The parsed JSON body a stubbed `fetch` was called with. Fails the test when the body is not a string. */
export const sentJsonBody = (init: RequestInit | undefined): unknown => {
  if (typeof init?.body !== "string") throw new Error("Expected the request to send a JSON string body");
  return JSON.parse(init.body);
};
