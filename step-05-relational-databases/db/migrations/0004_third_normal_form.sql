-- 3NF: category names depend on category identity, so store them once.
CREATE TABLE customers (
 org_id text NOT NULL, id uuid NOT NULL, name text NOT NULL, email text NOT NULL, city text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(org_id,id), UNIQUE(org_id,email),
 CHECK(length(trim(name)) > 0), CHECK(length(trim(email)) > 3), CHECK(length(trim(city)) > 0)
);
CREATE TABLE categories (
 org_id text NOT NULL, id uuid NOT NULL, name text NOT NULL, PRIMARY KEY(org_id,id), UNIQUE(org_id,name), CHECK(length(trim(name)) > 0)
);
CREATE TABLE products (
 org_id text NOT NULL, id uuid NOT NULL, category_id uuid NOT NULL, sku text NOT NULL, name text NOT NULL,
 unit_price numeric(12,2) NOT NULL CHECK(unit_price >= 0), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,id), UNIQUE(org_id,sku), CHECK(length(trim(name)) > 0),
 FOREIGN KEY(org_id,category_id) REFERENCES categories(org_id,id) ON DELETE RESTRICT
);
CREATE TABLE orders (
 org_id text NOT NULL, id uuid NOT NULL, customer_id uuid NOT NULL, status text NOT NULL,
 placed_at timestamptz NOT NULL, PRIMARY KEY(org_id,id), UNIQUE(org_id,id),
 FOREIGN KEY(org_id,customer_id) REFERENCES customers(org_id,id) ON DELETE RESTRICT,
 CHECK(status IN ('pending','processing','shipped','completed','paid','cancelled'))
);
CREATE TABLE order_items (
 org_id text NOT NULL, order_id uuid NOT NULL, line_number integer NOT NULL CHECK(line_number > 0), product_id uuid NOT NULL,
 quantity integer NOT NULL CHECK(quantity > 0),
 -- This is the immutable sale-time price, deliberately copied from the catalog.
 unit_price numeric(12,2) NOT NULL CHECK(unit_price >= 0),
 PRIMARY KEY(org_id,order_id,line_number), UNIQUE(org_id,order_id,line_number),
 FOREIGN KEY(org_id,order_id) REFERENCES orders(org_id,id) ON DELETE CASCADE,
 FOREIGN KEY(org_id,product_id) REFERENCES products(org_id,id) ON DELETE RESTRICT
);
INSERT INTO customers(org_id,id,name,email,city)
 SELECT org_id,md5(id)::uuid,name,email,city FROM staging.customers_2nf;
INSERT INTO categories(org_id,id,name)
 SELECT DISTINCT org_id,md5(category_name)::uuid,category_name FROM staging.products_2nf;
INSERT INTO products(org_id,id,category_id,sku,name,unit_price)
 SELECT p.org_id,md5(p.id)::uuid,md5(p.category_name)::uuid,p.sku,p.name,p.unit_price FROM staging.products_2nf p;
INSERT INTO orders(org_id,id,customer_id,status,placed_at)
 SELECT org_id,md5(id)::uuid,md5(customer_id)::uuid,status,placed_at::timestamptz FROM staging.orders_2nf;
INSERT INTO order_items(org_id,order_id,line_number,product_id,quantity,unit_price)
 SELECT org_id,md5(order_id)::uuid,line_number,md5(product_id)::uuid,quantity,unit_price FROM staging.order_items_2nf;
-- These canonical IDs keep the shared demo dataset available for tenant-safe copying.
UPDATE staging.flat_sales SET org_id='org_demo';

