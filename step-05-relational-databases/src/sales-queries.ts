import { z } from "zod";

export const questionSchema = z.enum([
  "monthly_revenue", "top_products", "best_customers", "revenue_by_city", "order_status_counts",
  "average_order_value", "repeat_customers", "category_revenue", "daily_orders", "largest_orders",
]);
export const businessQuestionInputSchema = z.object({ question: questionSchema }).strict();
export type BusinessQuestion = z.infer<typeof questionSchema>;

const normalized = {
  monthly_revenue: `SELECT date_trunc('month',o.placed_at)::date AS period, sum(i.quantity*i.unit_price)::numeric(12,2) AS revenue FROM orders o JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.id WHERE o.org_id=$1 GROUP BY 1 ORDER BY 1`,
  top_products: `SELECT p.name, sum(i.quantity)::int AS units, sum(i.quantity*i.unit_price)::numeric(12,2) AS revenue FROM products p JOIN order_items i ON i.org_id=p.org_id AND i.product_id=p.id WHERE p.org_id=$1 GROUP BY p.org_id,p.id,p.name ORDER BY revenue DESC,p.name LIMIT 5`,
  best_customers: `SELECT c.name, sum(i.quantity*i.unit_price)::numeric(12,2) AS revenue FROM customers c JOIN orders o ON o.org_id=c.org_id AND o.customer_id=c.id JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.id WHERE c.org_id=$1 GROUP BY c.name ORDER BY revenue DESC,c.name LIMIT 10`,
  revenue_by_city: `SELECT c.city, sum(i.quantity*i.unit_price)::numeric(12,2) AS revenue FROM customers c JOIN orders o ON o.org_id=c.org_id AND o.customer_id=c.id JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.id WHERE c.org_id=$1 GROUP BY c.city ORDER BY revenue DESC,c.city`,
  order_status_counts: `SELECT status,count(*)::int AS orders FROM orders WHERE org_id=$1 GROUP BY status ORDER BY status`,
  average_order_value: `SELECT avg(total)::numeric(12,2) AS average_order_value FROM (SELECT o.id,sum(i.quantity*i.unit_price) AS total FROM orders o JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.id WHERE o.org_id=$1 GROUP BY o.org_id,o.id) totals`,
  repeat_customers: `SELECT c.name,count(DISTINCT o.id)::int AS orders FROM customers c JOIN orders o ON o.org_id=c.org_id AND o.customer_id=c.id WHERE c.org_id=$1 GROUP BY c.name HAVING count(DISTINCT o.id)>1 ORDER BY orders DESC,c.name`,
  category_revenue: `SELECT c.name AS category,sum(i.quantity*i.unit_price)::numeric(12,2) AS revenue FROM categories c JOIN products p ON p.org_id=c.org_id AND p.category_id=c.id JOIN order_items i ON i.org_id=p.org_id AND i.product_id=p.id WHERE c.org_id=$1 GROUP BY c.name ORDER BY revenue DESC,c.name`,
  daily_orders: `SELECT placed_at::date AS day,count(*)::int AS orders FROM orders WHERE org_id=$1 GROUP BY placed_at::date ORDER BY day`,
  largest_orders: `SELECT o.id AS order_id,c.name AS customer,sum(i.quantity*i.unit_price)::numeric(12,2) AS total FROM orders o JOIN customers c ON c.org_id=o.org_id AND c.id=o.customer_id JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.id WHERE o.org_id=$1 GROUP BY o.org_id,o.id,c.name ORDER BY total DESC,o.id LIMIT 10`,
} satisfies Record<BusinessQuestion, string>;

// Expand the spreadsheet's parallel CSV cells at query time so comparisons
// include every product while still exposing the raw design's repeated facts.
const flatLines = `WITH flat_lines AS (
  SELECT f.org_id, f.sale_id, f.order_id, f.order_date, f.customer_name,
         f.customer_email, f.customer_city, trim(p.product_name) AS product_name,
         trim(c.category_name) AS category_name, trim(s.product_sku) AS product_sku,
         trim(v.product_price)::numeric(12,2) AS product_price, f.quantity, f.status
  FROM staging.flat_sales AS f
  CROSS JOIN LATERAL unnest(string_to_array(f.product_name, ', ')) WITH ORDINALITY AS p(product_name, position)
  CROSS JOIN LATERAL unnest(string_to_array(f.category_name, ', ')) WITH ORDINALITY AS c(category_name, position)
  CROSS JOIN LATERAL unnest(string_to_array(f.product_sku, ',')) WITH ORDINALITY AS s(product_sku, position)
  CROSS JOIN LATERAL unnest(string_to_array(f.product_price, ',')) WITH ORDINALITY AS v(product_price, position)
  WHERE f.org_id = $1
    AND p.position = c.position AND p.position = s.position AND p.position = v.position
)`;

const flat = {
  monthly_revenue: `${flatLines} SELECT date_trunc('month',order_date)::date AS period,sum(quantity*product_price)::numeric(12,2) AS revenue FROM flat_lines GROUP BY 1 ORDER BY 1`,
  top_products: `${flatLines} SELECT product_name AS name,sum(quantity)::int AS units,sum(quantity*product_price)::numeric(12,2) AS revenue FROM flat_lines GROUP BY product_name ORDER BY revenue DESC,name LIMIT 5`,
  best_customers: `${flatLines} SELECT customer_name AS name,sum(quantity*product_price)::numeric(12,2) AS revenue FROM flat_lines GROUP BY customer_name ORDER BY revenue DESC,name LIMIT 10`,
  revenue_by_city: `${flatLines} SELECT customer_city AS city,sum(quantity*product_price)::numeric(12,2) AS revenue FROM flat_lines GROUP BY customer_city ORDER BY revenue DESC,city`,
  order_status_counts: `${flatLines} SELECT status,count(DISTINCT order_id)::int AS orders FROM flat_lines GROUP BY status ORDER BY status`,
  average_order_value: `${flatLines} SELECT avg(total)::numeric(12,2) AS average_order_value FROM (SELECT org_id,order_id,sum(quantity*product_price) AS total FROM flat_lines GROUP BY org_id,order_id) totals`,
  repeat_customers: `${flatLines} SELECT customer_name AS name,count(DISTINCT order_id)::int AS orders FROM flat_lines GROUP BY customer_name HAVING count(DISTINCT order_id)>1 ORDER BY orders DESC,name`,
  category_revenue: `${flatLines} SELECT category_name AS category,sum(quantity*product_price)::numeric(12,2) AS revenue FROM flat_lines GROUP BY category_name ORDER BY revenue DESC,category`,
  daily_orders: `${flatLines} SELECT order_date AS day,count(DISTINCT order_id)::int AS orders FROM flat_lines GROUP BY order_date ORDER BY day`,
  largest_orders: `${flatLines} SELECT order_id,customer_name AS customer,sum(quantity*product_price)::numeric(12,2) AS total FROM flat_lines GROUP BY order_id,customer_name ORDER BY total DESC,order_id LIMIT 10`,
} satisfies Record<BusinessQuestion, string>;

export function sqlFor(question: BusinessQuestion, design: "flat" | "normalized"): string {
  return (design === "flat" ? flat : normalized)[question];
}

export async function runQuestionQuery(
  query: (sql: string, parameters: unknown[]) => Promise<unknown[]>,
  question: BusinessQuestion,
  organizationId: string,
  design: "flat" | "normalized",
): Promise<unknown[]> {
  return query(sqlFor(question, design), [organizationId]);
}

export async function compareQuestion(
  query: (sql: string, parameters: unknown[]) => Promise<unknown[]>,
  question: BusinessQuestion,
  organizationId: string,
) {
  const normalizedRows = await runQuestionQuery(query, question, organizationId, "normalized");
  const flatRows = await runQuestionQuery(query, question, organizationId, "flat");
  const comparable = (rows: unknown[]) => question === "largest_orders"
    ? rows.map((row) => {
      if (!row || typeof row !== "object") return row;
      const { customer, total } = row as { customer?: unknown; total?: unknown };
      return { customer, total };
    }).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
    : rows;
  return {
    question,
    normalized: normalizedRows,
    flat: flatRows,
    comparedBy: question === "largest_orders" ? "customer and total; order IDs are design-specific" : "complete result rows",
    equal: JSON.stringify(comparable(normalizedRows)) === JSON.stringify(comparable(flatRows)),
  };
}

export const schemaDescription = [
  { table: "staging.flat_sales", stage: "raw spreadsheet: repeated customer and product facts, comma-separated product/category/SKU/price cells; deliberately inconsistent customer city", tenantColumn: "org_id", primaryKey: "none declared", columns: "sale_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category_name, product_sku, product_price, quantity, status" },
  { table: "customers", stage: "3NF customer facts", tenantColumn: "org_id", primaryKey: "(org_id,id)", unique: "(org_id,email)", columns: "id, name, email, city, created_at" },
  { table: "categories", stage: "3NF category facts", tenantColumn: "org_id", primaryKey: "(org_id,id)", unique: "(org_id,name)", columns: "id, name" },
  { table: "products", stage: "3NF catalog facts", tenantColumn: "org_id", primaryKey: "(org_id,id)", unique: "(org_id,sku)", foreignKeys: "(org_id,category_id) references categories(org_id,id)", columns: "id, category_id, sku, name, unit_price, created_at" },
  { table: "orders", stage: "3NF order header facts", tenantColumn: "org_id", primaryKey: "(org_id,id)", foreignKeys: "(org_id,customer_id) references customers(org_id,id)", columns: "id, customer_id, status, placed_at" },
  { table: "order_items", stage: "3NF order lines; unit_price is the sale-time copy", tenantColumn: "org_id", primaryKey: "(org_id,order_id,line_number)", foreignKeys: "(org_id,order_id) references orders(org_id,id); (org_id,product_id) references products(org_id,id)", columns: "order_id, line_number, product_id, quantity, unit_price" },
];

export const toolReadOnlyAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;

