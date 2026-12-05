import { z } from "zod";
import type { QueryClient } from "./index";
import { EMBEDDING_DIMENSIONS, vectorLiteral } from "../embeddings.ts";

export const createProductInput = z.object({
  name: z.string().trim().min(1).max(200),
  sku: z.string().trim().min(1).max(80),
  description: z.string().trim().min(10).max(1_000),
  unitPrice: z.number().finite().min(0.01).max(9_999_999_999.99)
    .refine((value) => (value.toString().split(".")[1]?.length ?? 0) <= 2, "Price may have at most two decimal places."),
}).strict();

export type CreateProductInput = z.infer<typeof createProductInput>;

type CreatedProduct = {
  id: string;
  sku: string;
  name: string;
  description: string;
  unitPrice: string | number;
  createdAt: Date | string;
};

export async function createProductForTenant(
  client: QueryClient,
  orgId: string,
  input: CreateProductInput,
  embedding: readonly number[],
): Promise<{ id: string; sku: string; name: string; description: string; unitPrice: number; createdAt: Date | string }> {
  if (embedding.length !== EMBEDDING_DIMENSIONS || !embedding.every(Number.isFinite)) {
    throw new Error(`Product embedding must contain ${EMBEDDING_DIMENSIONS} finite numbers.`);
  }
  const inserted = await client.query<CreatedProduct>(
    `INSERT INTO products (org_id, sku, name, description, unit_price, description_embedding)
     VALUES ($1, $2, $3, $4, $5, $6::vector)
     RETURNING id, sku, name, description, unit_price AS "unitPrice", created_at AS "createdAt"`,
    [orgId, input.sku, input.name, input.description, input.unitPrice, vectorLiteral(embedding)],
  );
  const product = inserted.rows[0];
  if (!product) throw new Error("Product could not be created.");
  return { ...product, unitPrice: Number(product.unitPrice) };
}
