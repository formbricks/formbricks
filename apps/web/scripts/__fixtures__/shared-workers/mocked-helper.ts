import { greeting } from "./mocked";

// Imports `mocked.ts` back, as many of the app's modules do: that is how a kept mock was found again.
export const punctuate = (): string => `${greeting}!`;
