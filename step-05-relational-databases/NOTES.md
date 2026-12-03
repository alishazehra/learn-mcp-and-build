Live Step 05 MCP URL: https://learn-mcp-step-05.step-01-hello-world.workers.dev/mcp

Latest deployment: version 0e5d37d4-4384-423f-bb84-346c00b5655c (100% traffic), deployed 2026-12-03 17:39 UTC. Live verification on 2026-12-03: unauthenticated GET /mcp returned HTTP 401 with a `WWW-Authenticate` challenge, as expected for this protected endpoint. No authenticated Claude or ChatGPT client test was performed during this verification.

## Database design: 1NF, 2NF, and 3NF

Neon is the sales system of record. D1 remains only the Better Auth database for users, sessions, organizations, and memberships. Migration files in `db/migrations/` build the design from an intentionally messy demo spreadsheet. Each numbered migration runs once, in numeric order, and the runner records its filename in `public.step05_schema_migrations`.

### Starting point: `staging.flat_sales`

Migration `0001_flat_sales.sql` creates one spreadsheet-like table. It repeats a customer's name, email, and city on every sales row, and repeats product name, category, SKU, and sale price. All rows are dated in 2025. Rows `s016` and `s017` contain comma-separated product, category, SKU, and price lists. `s001` and `s012` record Amara Okafor in different cities, so the update anomaly is present in the seed data. The flat table intentionally has no declared key: the spreadsheet is the thing being repaired.

Run these examples against the demo data after migrations. They show the anomaly and roll back their changes so the shared demo data remains unchanged.

**Update anomaly:** one customer's city is copied into each sales row. Changing one copy creates another contradiction.

```sql
BEGIN;
SELECT sale_id, customer_email, customer_city
FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_email = 'amara@example.com'
ORDER BY sale_id;

UPDATE staging.flat_sales
SET customer_city = 'Oak Park'
WHERE org_id = 'org_demo' AND sale_id = 's001';

SELECT sale_id, customer_email, customer_city
FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_email = 'amara@example.com'
ORDER BY sale_id;
ROLLBACK;
```

**Insert anomaly:** customer details cannot be stored without inventing order and product details. This statement intentionally fails because required sales columns are absent; run it by itself in the SQL console.

```sql
INSERT INTO staging.flat_sales
  (org_id, sale_id, customer_name, customer_email, customer_city)
VALUES
  ('org_demo', 'customer-only', 'Riley Chen', 'riley@example.com', 'Portland');
```

**Delete anomaly:** removing every sales row for Grace also removes the only copies of Grace's name, email, and city. The transaction rolls back after the zero-row check.

```sql
BEGIN;
DELETE FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_email = 'grace@example.com';

SELECT count(*) AS remaining_customer_rows
FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_email = 'grace@example.com';
ROLLBACK;
```

### 1NF: one value per cell

Migration `0002_first_normal_form.sql` creates `staging.flat_sales_1nf`. The repeated product, category, SKU, and price lists are split by position with `unnest` and ordinality, so each output row has one product and the corresponding category, SKU, and price. For example, the two products in `s016` become two atomic order lines with prices 1299.00 and 149.00. Customer and order details still repeat at this stage.

### 2NF: facts depend on the whole key

Migration `0003_second_normal_form.sql` creates four staging tables: `customers_2nf`, `products_2nf`, `orders_2nf`, and `order_items_2nf`. Customer facts move to the customer table, catalog facts move to products, order facts move to order headers, and quantity plus sale-time price remain on the order line. A line is identified by its organization, order, and line number; product and order details are no longer repeated as line facts. When the spreadsheet contains conflicting customer or catalog facts, the staging transform deterministically chooses the latest dated observation, with `sale_id` as the tie-breaker. The conflicting original rows remain available in `staging.flat_sales` for comparison.

### 3NF: remove transitive dependencies

Migration `0004_third_normal_form.sql` creates the final business design with exactly five normalized tables: `customers`, `categories`, `products`, `orders`, and `order_items`. Category names live in `categories`; a product stores only its category key. Customer details live in `customers`; an order stores only its customer key. Each table has `org_id` in its primary key. Every relationship foreign key includes `org_id`, so a row cannot point to a parent row belonging to a different company. The DDL adds non-null, check, and unique constraints to each table.

`order_items.unit_price` is a deliberate historical copy. It records what the buyer paid on that sale. A later change to `products.unit_price` does not rewrite an existing order line because there is no trigger or update path coupling those two columns.

```mermaid
erDiagram
    customers ||--o{ orders : "(org_id, customer_id)"
    categories ||--o{ products : "(org_id, category_id)"
    orders ||--o{ order_items : "(org_id, order_id)"
    products ||--o{ order_items : "(org_id, product_id)"
    customers {
        text org_id PK
        uuid id PK
        text name
        text email UK
        text city
        timestamptz created_at
    }
    categories {
        text org_id PK
        uuid id PK
        text name UK
    }
    products {
        text org_id PK
        uuid id PK
        uuid category_id FK
        text sku UK
        text name
        numeric unit_price
        timestamptz created_at
    }
    orders {
        text org_id PK
        uuid id PK
        uuid customer_id FK
        text status
        timestamptz placed_at
    }
    order_items {
        text org_id PK
        uuid order_id PK, FK
        int line_number PK
        uuid product_id FK
        int quantity
        numeric unit_price
    }
```

The composite foreign keys represented above include `org_id` on both sides. The actual constraints and their referenced columns are declared in migration `0004_third_normal_form.sql`.

## MCP tools

All three data tools are read-only, use `readOnlyHint`, and run without any organization ID in their arguments. The server derives the user and selected company from the verified OAuth token, then checks the current D1 membership before dispatching the tool.

- `describe_schema` returns fixed metadata for `staging.flat_sales` and the five final tables: columns, tenant keys, primary and unique keys, and foreign-key relationships. It reads no tenant's sales rows.
- `answer_business_question` accepts a strict Zod enum and executes only the matching parameterized query. It does not accept SQL, filters, or organization IDs.
- `compare_designs` takes the same enum value and runs that exact business question against `staging.flat_sales` and the normalized tables, binding the same authenticated company to both. It returns both result sets and reports whether they match. The flat data's multi-product cells and inconsistent city can explain differences for affected questions.

The ten supported question names are `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_city`, `order_status_counts`, `average_order_value`, `repeat_customers`, `category_revenue`, `daily_orders`, and `largest_orders`.

## Migration and seed commands

Copy `.dev.vars.example` to the ignored `.dev.vars` file and set a Step 05 Neon connection string and a new Better Auth secret. The Neon connection string stays local; it is not tracked. `DATABASE_URL` may also be supplied in the process environment.

From this step directory:

```powershell
npm install
npm run db:neon:migrate
npm run db:seed:sales
```

The migration runner applies numbered SQL files in order and skips filenames already recorded in `public.step05_schema_migrations`. The seed script requires `SEED_USER_EMAIL` to identify the intended signed-in account, then resolves that account's unexpired D1 session and selected organization membership. It never chooses a tenant by looking only for one organization across all users' sessions, and it stops if the email has no active selected membership or more than one selected organization. Set the email for the account signed in to Step 05, then run:

```powershell
$env:SEED_USER_EMAIL = 'you@example.com'
npm run db:seed:sales
```

It reads local Step 05 D1 by default. Set `SEED_AUTH_REMOTE=1` to resolve the remote Step 05 D1 instead. Parameterized inserts copy `staging.flat_sales` and the five normalized tables from `org_demo`; staging checks `(org_id, sale_id)` and normalized copies use tenant-aware conflict keys, making reruns idempotent.

For actual SQL integration tests, `npm run test:integration` reads the ignored `.env`, checks through the Neon API that its endpoint belongs to a dedicated Step 05 test child branch of `production`, reruns migrations idempotently, and runs tests whose fixture rows are rolled back. It refuses the `step-05` branch and production/default branches.

## Verification performed

- `npm.cmd run typecheck`: passed (`wrangler types && tsc --noEmit`, exit code 0).
- `npm.cmd test`: passed (16 tests: 14 passed, 0 failed, 2 integration tests skipped because this command does not supply Neon credentials).
- Neon migrations: all four numbered migrations were applied in order on a temporary child branch from `production`; the integration-test runner verified the endpoint and migration runner rerun skipped the already recorded files.
- `npm.cmd run test:integration`: passed (2 tests, 2 passed, 0 failed, 0 skipped). It executed all ten actual flat and normalized business queries and comparisons, checked tenant-aware foreign-key rejection and organization-scoped results, and verified historical order-item prices. Test fixtures were rolled back.
- On 2026-12-03, the authenticated Step 05 D1 session and its current membership both resolved to the same selected company. The `step-05` Neon branch contained no sales rows for that company, while the demo sales rows existed under `org_demo`; this tenant mismatch caused the signed-in company’s list and business queries to return empty results.
- Ran the idempotent seed against the verified Step 05 Neon branch. It copied only missing staging and normalized demo rows into the selected company; it did not delete or update existing customer, product, order, or historical sale-price records. Read-only checks then returned 5 customers, 7 products, and 16 orders for that company. The three list-tool query shapes and all ten normalized business-question queries returned rows. `monthly_revenue` returned 12 rows from both designs. A separate tenant-scoped product query against `org_demo` returned only that tenant's rows.
- `npm.cmd test`: passed (16 tests: 14 passed, 0 failed, 2 Neon tests skipped because this command did not receive `STEP05_TEST_DATABASE_URL`). The Neon integration tests were run separately against the verified `step-05` branch: 2 passed, 0 failed, 0 skipped. They covered all ten questions and comparisons, tenant-scoped queries and foreign-key rejection, and historical sale prices; transactional test records were rolled back.
- `npm.cmd run typecheck`: passed (`wrangler types && tsc --noEmit`, exit code 0). `git diff --check`: passed.
- Fixed `top_products` in both designs to rank by total historical line revenue (`quantity * unit_price`), descending, and return at most five rows. Unit and Neon integration tests checked descending ranking, exact five-row results on demo data, and agreement with an independent normalized revenue aggregate.
- PostgreSQL order IDs were all canonical UUIDs (42 checked). Twenty-four did not have RFC version/variant bits and were rejected by the old validator. The tool now accepts canonical PostgreSQL UUIDs without changing any stored IDs. Read-only checks found 0 orphan orders and 0 orphan order items; 59 order items remained, including historical prices that differ from current catalog prices. Retrieval of an existing previously rejected order returned its existing line and sale-time price.
- Final verification for these fixes: `npm.cmd test` passed (18 tests: 16 passed, 0 failed, 2 Neon tests skipped in the unit command); Neon integration tests on verified branch `step-05` passed (2 passed, 0 failed, 0 skipped); `npm.cmd run typecheck` passed; `git diff --check` passed. Read-only Step 05 branch queries confirmed five revenue-ranked products and successful UUID-scoped order retrieval for the authenticated company's selected organization.
- Deployed Step 05 Worker `learn-mcp-step-05`; Wrangler reported version `0e5d37d4-4384-423f-bb84-346c00b5655c` at 100% traffic. The live `/mcp` endpoint returned HTTP 401 and a `WWW-Authenticate` challenge when requested without credentials. This confirms the protected route is live; no authenticated MCP call through Claude or ChatGPT was performed.

## Reflection

What I learned: [write your own reflection after reviewing the schema and tools].
What was hard and how I got past it: [write your own reflection].
What I will learn next on my own: [write your own reflection].
