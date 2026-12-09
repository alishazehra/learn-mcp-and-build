import type { QueryClient } from "./index.ts";

export type PriceRow = { supplierSku: string; productName: string; price: number; stockQty: number };
export type ParsedRow = PriceRow & { line: number };
export type RowFailure = { line: number; reason: string };
export type ImportResult = { imported: number; failed: RowFailure[] };

const requiredColumns = ["supplier_sku", "product_name", "price", "stock_qty"] as const;

/** Parses a supplier price-list CSV. A bad row is reported, never fatal. */
export function parsePriceListCsv(csv: string): { rows: ParsedRow[]; failures: RowFailure[] } {
  const lines = csv.replace(/\r\n?/g, "\n").split("\n");
  const header = (lines.shift() ?? "").split(",").map((cell) => cell.trim().toLowerCase());
  const missing = requiredColumns.filter((column) => !header.includes(column));
  if (missing.length > 0) throw new Error(`CSV is missing column(s): ${missing.join(", ")}`);
  const cell = (cells: string[], column: string) => cells[header.indexOf(column)]?.trim() ?? "";

  const rows: ParsedRow[] = [];
  const failures: RowFailure[] = [];
  const seen = new Set<string>();
  lines.forEach((text, index) => {
    const line = index + 2;
    if (!text.trim()) return;
    const cells = text.split(",");
    const supplierSku = cell(cells, "supplier_sku");
    const productName = cell(cells, "product_name");
    const rawPrice = cell(cells, "price");
    const rawStock = cell(cells, "stock_qty");
    const price = Number(rawPrice);
    const stockQty = Number(rawStock);

    if (!supplierSku) return failures.push({ line, reason: "supplier_sku is empty" });
    if (!productName) return failures.push({ line, reason: "product_name is empty" });
    if (!Number.isFinite(price) || price <= 0) return failures.push({ line, reason: `price "${rawPrice}" is not a positive number` });
    if (!Number.isInteger(stockQty) || stockQty < 0) return failures.push({ line, reason: `stock_qty "${rawStock}" is not a whole number >= 0` });
    if (seen.has(supplierSku)) return failures.push({ line, reason: `duplicate supplier_sku ${supplierSku}` });
    seen.add(supplierSku);
    rows.push({ line, supplierSku, productName, price, stockQty });
  });
  return { rows, failures };
}

/**
 * Upserts products and records a stock-count movement for each row, always for
 * the caller's company. A row that fails is collected and the rest continue.
 */
export async function importPriceListRows(
  client: QueryClient,
  orgId: string,
  userId: string,
  rows: readonly ParsedRow[],
): Promise<ImportResult> {
  let imported = 0;
  const failed: RowFailure[] = [];
  for (const row of rows) {
    try {
      const product = await client.query(
        `INSERT INTO products (org_id, sku, name, unit_price) VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id, sku) DO UPDATE SET name = EXCLUDED.name, unit_price = EXCLUDED.unit_price
         RETURNING id`,
        [orgId, row.supplierSku, row.productName, row.price],
      );
      const productId = product.rows[0]?.id;
      if (!productId) throw new Error("product was not saved");
      if (row.stockQty !== 0) {
        await client.query(
          `INSERT INTO stock_movements (org_id, product_id, quantity_delta, reason, note, created_by)
           VALUES ($1, $2, $3, 'count', 'Price list import', $4)`,
          [orgId, productId, row.stockQty, userId],
        );
      }
      imported += 1;
    } catch (error) {
      failed.push({ line: row.line, reason: error instanceof Error ? error.message.slice(0, 120) : "row failed" });
    }
  }
  return { imported, failed };
}

export function importSummary(result: ImportResult): string {
  const reasons = result.failed.map((row) => `line ${row.line}: ${row.reason}`).join("; ");
  return `imported ${result.imported} rows, failed ${result.failed.length} rows${reasons ? ` (${reasons})` : ""}`;
}
