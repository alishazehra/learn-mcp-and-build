CREATE SCHEMA staging;
CREATE TABLE staging.flat_sales (
  org_id text NOT NULL,
  sale_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_name text NOT NULL,
  category_name text NOT NULL,
  product_sku text NOT NULL,
  product_price text NOT NULL,
  quantity integer NOT NULL,
  status text NOT NULL
);
INSERT INTO staging.flat_sales VALUES
('org_demo','s001','o001','2025-01-12','Amara Okafor','amara@example.com','Chicago','Alder Laptop','Computers','LAP-14','1299',1,'completed'),
('org_demo','s002','o001','2025-01-12','Amara Okafor','amara@example.com','Chicago','USB-C Dock','Accessories','DOC-USBC','149',1,'completed'),
('org_demo','s003','o002','2025-02-02','Noah Williams','noah@example.com','Austin','Pioneer Phone','Phones','PHN-PRO','799',2,'processing'),
('org_demo','s004','o003','2025-03-18','Sofia Patel','sofia@example.com','Seattle','Summit Monitor','Displays','MON-27','249',2,'shipped'),
('org_demo','s005','o004','2025-04-07','Mateo Rivera','mateo@example.com','Denver','Alder Laptop','Computers','LAP-14','1299',1,'completed'),
('org_demo','s006','o005','2025-05-25','Grace Kim','grace@example.com','Boston','Ergo Chair','Furniture','CHR-ERG','329',1,'completed'),
('org_demo','s007','o006','2025-06-10','Amara Okafor','amara@example.com','Chicago','Pioneer Phone','Phones','PHN-PRO','749',1,'completed'),
('org_demo','s008','o007','2025-07-15','Noah Williams','noah@example.com','Austin','Quiet Keyboard','Accessories','KEY-MECH','89',2,'pending'),
('org_demo','s009','o008','2025-08-03','Sofia Patel','sofia@example.com','Seattle','Wireless Mouse','Accessories','MSE-WL','29',3,'shipped'),
('org_demo','s010','o009','2025-09-21','Mateo Rivera','mateo@example.com','Denver','USB-C Dock','Accessories','DOC-USBC','149',2,'completed'),
('org_demo','s011','o010','2025-10-11','Grace Kim','grace@example.com','Boston','Summit Monitor','Displays','MON-27','239',1,'paid'),
-- The same customer's city differs here on purpose: this is an update anomaly.
('org_demo','s012','o011','2025-11-09','Amara Okafor','amara@example.com','Evanston','Alder Laptop','Computers','LAP-14','1249',1,'completed'),
('org_demo','s013','o012','2025-12-04','Noah Williams','noah@example.com','Austin','Pioneer Phone','Phones','PHN-PRO','779',1,'completed'),
('org_demo','s014','o013','2025-12-18','Sofia Patel','sofia@example.com','Seattle','Summit Monitor','Displays','MON-27','249',1,'completed'),
('org_demo','s015','o014','2025-12-20','Grace Kim','grace@example.com','Boston','USB-C Dock','Accessories','DOC-USBC','149',1,'completed'),
('org_demo','s016','o015','2025-12-27','Mateo Rivera','mateo@example.com','Denver','Alder Laptop, USB-C Dock','Computers, Accessories','LAP-14,DOC-USBC','1299,149',1,'completed'),
('org_demo','s017','o016','2025-12-29','Grace Kim','grace@example.com','Boston','Wireless Mouse, Quiet Keyboard','Accessories, Accessories','MSE-WL,KEY-MECH','29,89',1,'completed');
