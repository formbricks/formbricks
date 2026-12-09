/**
 * A kit PATCH body as the kit service takes it: the `expectedUpdatedAt` precondition the body carries as
 * an ISO string becomes a `Date`, and is left out when the body has none.
 */
export const withPrecondition = <T extends { expectedUpdatedAt?: string }>({
  expectedUpdatedAt,
  ...fields
}: T): Omit<T, "expectedUpdatedAt"> & { expectedUpdatedAt?: Date } => ({
  ...fields,
  ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt: new Date(expectedUpdatedAt) }),
});
