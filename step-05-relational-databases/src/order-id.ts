import { z } from "zod";

// PostgreSQL accepts any 128-bit UUID value; do not require RFC version/variant bits.
export const orderIdSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && orderIdSchema.safeParse(value).success;
}
