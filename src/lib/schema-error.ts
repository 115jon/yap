/**
 * Whether a database error says the schema lacks something a statement
 * needs (a column or a table), as on a database a migration has not reached
 * yet. Any other failure (a timeout, an overload) is not one.
 */
export function isSchemaError(error: unknown): boolean {
  return (
    error instanceof Error && /no such (column|table)/i.test(error.message)
  );
}
