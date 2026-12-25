/** The integration OAuth endpoints share the same success envelope. */
export const readAuthorizationUrl = async (response: Response): Promise<string> => {
  const { data } = (await response.json()) as { data: { authUrl: string } };
  return data.authUrl;
};
