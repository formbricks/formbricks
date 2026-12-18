/** Better Auth gives each state definition a separate slot in the current request. */
export const mockRequestState = (values: Map<object, unknown>) => ({
  defineRequestState: (init: () => unknown) => {
    const ref = {};
    return {
      get: () => Promise.try(() => (values.has(ref) ? values.get(ref) : init())),
      set: (value: unknown) => {
        values.set(ref, value);
        return Promise.resolve();
      },
    };
  },
});
