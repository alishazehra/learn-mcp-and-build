import type { QueryClient } from "./index.ts";

export const MANAGER_APPROVAL_THRESHOLD = 500;

export function purchaseOrderTotal(items: ReadonlyArray<{ quantity: number; unitCost: number }>): number {
  return Number(items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0).toFixed(2));
}

/** POs above $500 need a manager; $500 or less staff can create directly. */
export function requiresManagerApproval(total: number): boolean {
  return total > MANAGER_APPROVAL_THRESHOLD;
}

function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, "\\$&")}%`;
}

export type ProductStockRow = {
  id: string;
  sku: string;
  name: string;
  unitPrice: number;
  reorderPoint: number;
  onHand: number;
  lowStock: boolean;
};

/** Products with their on-hand stock derived from the movement ledger (never stored). */
export async function listProductsWithStock(
  client: QueryClient,
  orgId: string,
  input: { search?: string; limit: number; offset: number },
): Promise<ProductStockRow[]> {
  const result = await client.query(
    `SELECT p.id, p.sku, p.name, p.unit_price AS "unitPrice", p.reorder_point AS "reorderPoint",
            COALESCE(SUM(m.quantity_delta), 0)::int AS "onHand"
     FROM products p
     LEFT JOIN stock_movements m ON m.org_id = p.org_id AND m.product_id = p.id
     WHERE p.org_id = $1
       AND ($2::text IS NULL OR p.name ILIKE $2 ESCAPE '\\' OR p.sku ILIKE $2 ESCAPE '\\')
     GROUP BY p.org_id, p.id
     ORDER BY p.name, p.id
     LIMIT $3 OFFSET $4`,
    [orgId, input.search ? likePattern(input.search) : null, input.limit, input.offset],
  );
  return result.rows.map((row) => ({
    ...row,
    unitPrice: Number(row.unitPrice),
    onHand: Number(row.onHand),
    lowStock: Number(row.onHand) <= Number(row.reorderPoint),
  }));
}

export async function getStockLevel(client: QueryClient, orgId: string, productId: string) {
  const product = await client.query(
    `SELECT p.id, p.sku, p.name, p.unit_price AS "unitPrice", p.reorder_point AS "reorderPoint",
            COALESCE(SUM(m.quantity_delta), 0)::int AS "onHand"
     FROM products p
     LEFT JOIN stock_movements m ON m.org_id = p.org_id AND m.product_id = p.id
     WHERE p.org_id = $1 AND p.id = $2
     GROUP BY p.org_id, p.id
     LIMIT 1`,
    [orgId, productId],
  );
  if (!product.rows[0]) return undefined;
  const movements = await client.query(
    `SELECT id, quantity_delta AS "quantityDelta", reason, note, created_at AS "createdAt"
     FROM stock_movements WHERE org_id = $1 AND product_id = $2
     ORDER BY created_at DESC, id DESC LIMIT 10`,
    [orgId, productId],
  );
  const row = product.rows[0];
  return {
    ...row,
    unitPrice: Number(row.unitPrice),
    onHand: Number(row.onHand),
    lowStock: Number(row.onHand) <= Number(row.reorderPoint),
    movements: movements.rows,
  };
}

/** Appends to the ledger after proving the product belongs to this company. */
export async function recordStockMovement(
  client: QueryClient,
  orgId: string,
  input: { productId: string; quantityDelta: number; reason: string; note?: string; userId: string },
) {
  const product = await client.query("SELECT id FROM products WHERE org_id = $1 AND id = $2 LIMIT 1", [orgId, input.productId]);
  if (!product.rows[0]) throw new Error("Product was not found in this company.");
  const inserted = await client.query(
    `INSERT INTO stock_movements (org_id, product_id, quantity_delta, reason, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, quantity_delta AS "quantityDelta", reason, created_at AS "createdAt"`,
    [orgId, input.productId, input.quantityDelta, input.reason, input.note ?? null, input.userId],
  );
  return inserted.rows[0];
}

export async function listSuppliers(client: QueryClient, orgId: string, input: { limit: number; offset: number }) {
  const result = await client.query(
    `SELECT id, name, email, phone, payment_terms_days AS "paymentTermsDays", notes
     FROM suppliers WHERE org_id = $1 ORDER BY name, id LIMIT $2 OFFSET $3`,
    [orgId, input.limit, input.offset],
  );
  return result.rows;
}

export async function createPurchaseOrder(
  client: QueryClient,
  orgId: string,
  input: {
    supplierId: string;
    items: ReadonlyArray<{ productId: string; quantity: number; unitCost: number }>;
    userId: string;
    status: "approved" | "pending_approval";
  },
) {
  const supplier = await client.query("SELECT id FROM suppliers WHERE org_id = $1 AND id = $2 LIMIT 1", [orgId, input.supplierId]);
  if (!supplier.rows[0]) throw new Error("Supplier was not found in this company.");

  const productIds = input.items.map((item) => item.productId);
  const products = await client.query("SELECT id FROM products WHERE org_id = $1 AND id = ANY($2::uuid[])", [orgId, productIds]);
  if (products.rows.length !== new Set(productIds).size) throw new Error("One or more products were not found in this company.");

  const order = await client.query(
    `INSERT INTO purchase_orders (org_id, supplier_id, status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, status, created_at AS "createdAt"`,
    [orgId, input.supplierId, input.status, input.userId,
      input.status === "approved" ? input.userId : null, input.status === "approved" ? new Date().toISOString() : null],
  );
  const purchaseOrder = order.rows[0];
  for (const [index, item] of input.items.entries()) {
    await client.query(
      `INSERT INTO purchase_order_items (org_id, purchase_order_id, line_number, product_id, quantity, unit_cost)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [orgId, purchaseOrder.id, index + 1, item.productId, item.quantity, item.unitCost],
    );
  }
  return { ...purchaseOrder, total: purchaseOrderTotal(input.items) };
}

export async function listPurchaseOrders(client: QueryClient, orgId: string, input: { limit: number }) {
  // The items are summed in a subquery: purchase_orders has a composite
  // primary key (org_id, id), so GROUP BY po.id does not let Postgres infer
  // the other po columns and the query would be rejected.
  const result = await client.query(
    `SELECT po.id, po.status, po.created_at AS "createdAt", po.approved_at AS "approvedAt",
            s.name AS "supplierName",
            COALESCE((SELECT SUM(i.quantity * i.unit_cost) FROM purchase_order_items i
                      WHERE i.org_id = po.org_id AND i.purchase_order_id = po.id), 0)::numeric(12, 2) AS total
     FROM purchase_orders po
     JOIN suppliers s ON s.org_id = po.org_id AND s.id = po.supplier_id
     WHERE po.org_id = $1
     ORDER BY po.created_at DESC, po.id
     LIMIT $2`,
    [orgId, input.limit],
  );
  return result.rows.map((row) => ({ ...row, total: Number(row.total) }));
}

/** A manager can approve or reject any PO; the decision is recorded with who and when. */
export async function decidePurchaseOrder(
  client: QueryClient,
  orgId: string,
  input: { purchaseOrderId: string; decision: "approved" | "rejected"; managerId: string },
) {
  const updated = await client.query(
    `UPDATE purchase_orders
     SET status = $3, approved_by = $4, approved_at = now()
     WHERE org_id = $1 AND id = $2 AND status = 'pending_approval'
     RETURNING id, status, approved_at AS "approvedAt"`,
    [orgId, input.purchaseOrderId, input.decision, input.managerId],
  );
  return updated.rows[0];
}

export async function updateSupplier(
  client: QueryClient,
  orgId: string,
  input: { supplierId: string; name?: string; email?: string; phone?: string; paymentTermsDays?: number; notes?: string },
) {
  const updated = await client.query(
    `UPDATE suppliers SET
       name = COALESCE($3, name),
       email = COALESCE($4, email),
       phone = COALESCE($5, phone),
       payment_terms_days = COALESCE($6, payment_terms_days),
       notes = COALESCE($7, notes)
     WHERE org_id = $1 AND id = $2
     RETURNING id, name, email, phone, payment_terms_days AS "paymentTermsDays", notes`,
    [orgId, input.supplierId, input.name ?? null, input.email ?? null, input.phone ?? null, input.paymentTermsDays ?? null, input.notes ?? null],
  );
  return updated.rows[0];
}

export async function getCompanySettings(client: QueryClient, orgId: string) {
  const settings = await client.query(
    `SELECT org_id AS "orgId", name, currency, default_reorder_point AS "defaultReorderPoint"
     FROM companies WHERE org_id = $1 LIMIT 1`,
    [orgId],
  );
  return settings.rows[0];
}
