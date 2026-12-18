/**
 * Code-unit order: what a bare `sort()` gives strings, but stated, and independent of the machine's
 * locale data. Scripts whose output is committed or compared sort with it (ENG-7889).
 */
export const compareCodeUnits = (a, b) => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};
