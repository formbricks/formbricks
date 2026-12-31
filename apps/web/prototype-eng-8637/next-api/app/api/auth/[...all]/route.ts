// PROTOTYPE (ENG-8637), throwaway. The Better Auth mount, re-exported from the app (route segment config can't be re-exported).
export { GET, POST } from "@/app/api/auth/[...all]/route";

export const fetchCache = "force-no-store";
