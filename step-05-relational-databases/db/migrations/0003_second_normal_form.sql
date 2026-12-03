-- 2NF: separate facts dependent only on customer, product, or order from line facts.
CREATE TABLE staging.customers_2nf (
 org_id text NOT NULL, id text NOT NULL, name text NOT NULL, email text NOT NULL, city text NOT NULL,
 PRIMARY KEY (org_id,id), UNIQUE (org_id,email), CHECK (length(trim(name)) > 0), CHECK (length(trim(city)) > 0)
);
CREATE TABLE staging.products_2nf (
 org_id text NOT NULL, id text NOT NULL, sku text NOT NULL, name text NOT NULL, category_name text NOT NULL,
 unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0), PRIMARY KEY (org_id,id), UNIQUE (org_id,sku), CHECK (length(trim(name)) > 0)
);
CREATE TABLE staging.orders_2nf (
 org_id text NOT NULL, id text NOT NULL, customer_id text NOT NULL, status text NOT NULL,
 placed_at date NOT NULL, PRIMARY KEY (org_id,id), FOREIGN KEY (org_id,customer_id) REFERENCES staging.customers_2nf(org_id,id),
 CHECK (status IN ('pending','processing','shipped','completed','paid','cancelled'))
);
CREATE TABLE staging.order_items_2nf (
 org_id text NOT NULL, order_id text NOT NULL, line_number integer NOT NULL CHECK(line_number > 0), product_id text NOT NULL,
 quantity integer NOT NULL CHECK(quantity > 0), unit_price numeric(12,2) NOT NULL CHECK(unit_price >= 0),
 PRIMARY KEY(org_id,order_id,line_number), FOREIGN KEY(org_id,order_id) REFERENCES staging.orders_2nf(org_id,id),
 FOREIGN KEY(org_id,product_id) REFERENCES staging.products_2nf(org_id,id)
);
INSERT INTO staging.customers_2nf
SELECT org_id, 'cust-'||md5(customer_email), customer_name, customer_email, customer_city
FROM (
 SELECT DISTINCT ON (org_id,customer_email) org_id,customer_email,customer_name,customer_city
 FROM staging.flat_sales_1nf
 ORDER BY org_id,customer_email,order_date DESC,sale_id DESC
) latest_customer;
INSERT INTO staging.products_2nf
SELECT org_id, 'prod-'||md5(product_sku), product_sku, product_name, category_name, product_price
FROM (
 SELECT DISTINCT ON (org_id,product_sku) org_id,product_sku,product_name,category_name,product_price
 FROM staging.flat_sales_1nf
 ORDER BY org_id,product_sku,order_date DESC,sale_id DESC
) latest_product;
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_id, 'cust-'||md5(customer_email), status, order_date FROM staging.flat_sales_1nf;
INSERT INTO staging.order_items_2nf
SELECT org_id, order_id, row_number() OVER (PARTITION BY org_id,order_id ORDER BY sale_id,product_sku)::integer,
       'prod-'||md5(product_sku), quantity, product_price FROM staging.flat_sales_1nf;

