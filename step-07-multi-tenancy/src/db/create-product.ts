import { z } from "zod";
import type { QueryClient } from "./index";

export const createProductInput = z.object({
  name: z.string().trim().min(1).max(200),
  sku: z.string().trim().min(1).max(80),
  unitPrice: z.number().finite().min(0.01).max(9_999_999_999.99)
    .refine((value) => (value.toString().split(".")[1]?.length ?? 0) <= 2, "Price may have at most two decimal places."),
}).strict();

export type CreateProductInput = z.infer<typeof createProductInput>;

type CreatedProduct = {
  id: string;
  sku: string;
  name: string;
  unitPrice: string | number;
  createdAt: Date | string;
};

export async function createProductForTenant(
  client: QueryClient,
  orgId: string,
  input: CreateProductInput,
): Promise<{ id: string; sku: string; name: string; unitPrice: number; createdAt: Date | string }> {
  const inserted = await client.query<CreatedProduct>(
    `INSERT INTO products (org_id, sku, name, unit_price)
     VALUES ($1, $2, $3, $4)
     RETURNING id, sku, name, unit_price AS "unitPrice", created_at AS "createdAt"`,
    [orgId, input.sku, input.name, input.unitPrice],
  );
  const product = inserted.rows[0];
  if (!product) throw new Error("Product could not be created.");
  return { ...product, unitPrice: Number(product.unitPrice) };
}
