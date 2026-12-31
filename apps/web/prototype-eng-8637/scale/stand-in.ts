// PROTOTYPE (ENG-8699), throwaway. A Web handler standing in for a real route: answers with its pattern.
export const standIn =
  (pattern: string) =>
  async (request: Request): Promise<Response> => {
    if (new URL(request.url).searchParams.has("boom")) throw new Error("stand-in failure");
    return new Response(JSON.stringify({ pattern }), { headers: { "content-type": "application/json" } });
  };
