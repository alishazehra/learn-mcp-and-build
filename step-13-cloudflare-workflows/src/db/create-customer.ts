import { z } from "zod";
import type { QueryClient } from "./index";

export const createCustomerInput = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320),
  city: z.string().trim().min(1).max(120),
}).strict();

export type CreateCustomerInput = z.infer<typeof createCustomerInput>;

type CreatedCustomer = {
  id: string;
  name: string;
  email: string;
  city: string;
  createdAt: Date | string;
};

export async function createCustomerForTenant(
  client: QueryClient,
  orgId: string,
  input: CreateCustomerInput,
): Promise<CreatedCustomer> {
  const inserted = await client.query<CreatedCustomer>(
    `INSERT INTO customers (org_id, name, email, city)
     VALUES ($1, $2, $3, $4)
     RETURNING id, name, email, city, created_at AS "createdAt"`,
    [orgId, input.name, input.email, input.city],
  );
  const customer = inserted.rows[0];
  if (!customer) throw new Error("Customer could not be created.");
  return customer;
}
