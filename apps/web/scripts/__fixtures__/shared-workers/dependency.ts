let calls = 0;

/** 1 in every file, unless the module outlived the file before. */
export const countCalls = (): number => (calls += 1);
