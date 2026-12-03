-- 1NF: split the deliberately multi-value row into atomic line rows.
CREATE TABLE staging.flat_sales_1nf (
  org_id text NOT NULL, sale_id text NOT NULL, order_id text NOT NULL, order_date date NOT NULL,
  customer_name text NOT NULL, customer_email text NOT NULL, customer_city text NOT NULL,
  product_name text NOT NULL, category_name text NOT NULL, product_sku text NOT NULL,
  product_price numeric(12,2) NOT NULL, quantity integer NOT NULL, status text NOT NULL
);
INSERT INTO staging.flat_sales_1nf
SELECT org_id, sale_id, order_id, order_date, customer_name, customer_email, customer_city,
       trim(p.product_name), trim(c.category_name), trim(sku.product_sku), trim(price.product_price)::numeric(12,2), quantity, status
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(string_to_array(f.product_name, ', ')) WITH ORDINALITY p(product_name, n)
CROSS JOIN LATERAL unnest(string_to_array(f.category_name, ', ')) WITH ORDINALITY c(category_name, n2)
CROSS JOIN LATERAL unnest(string_to_array(f.product_sku, ',')) WITH ORDINALITY sku(product_sku, n3)
CROSS JOIN LATERAL unnest(string_to_array(f.product_price, ',')) WITH ORDINALITY price(product_price, n4)
WHERE p.n = c.n2 AND p.n = sku.n3 AND p.n = price.n4;
