# Step 05 - Relational Databases and Normal Forms with Neon
Live MCP URL: https://learn-mcp-step-05.step-01-hello-world.workers.dev/mcp

## What I Built
Step 04 server is now running on Neon Postgres. D1 is only for auth.
KV notes tools ko sales data se replace kar diya hai.
The server has 3 read-only tools:
- describe_schema
- answer_business_question
- compare_designs

## Database Design - 1NF, 2NF, 3NF Walkthrough

### Starting Point: Flat Spreadsheet - staging.flat_sales
One row = one order line. The customer name, email, and city, and the product name, category, and price were repeated in every row.
Problems:
- Update Anomaly: A customer's city was Karachi in one order and Lahore in another.
- Insert Anomaly: We could not add a new customer without an order.
- Delete Anomaly: Deleting an order also deleted the customer's data.

### 1NF
Rule: Each cell should contain only one value.
Fix: Split rows with multiple products in one cell into separate rows.

### 2NF
Rule: Each column should depend on the whole key, not just part of it.
Fix: The customer name depended only on order_id, and the product name depended only on product_id. So we created separate tables: customers, products, orders, order_items.

### 3NF
Rule: No column should depend on another non-key column.
Fix: Created a separate categories table for product categories.

### Copy On Purpose - unit_price
Kept unit_price in order_items, even though this breaks 3NF.
Reason: If the catalog price changes, the price of an earlier sale should not change.

### Final Tables (All with org_id)
- customers (org_id, customer_id, name, email, city)
- categories (org_id, category_id, name)
- products (org_id, product_id, category_id, name, price)
- orders (org_id, order_id, customer_id, order_date)
- order_items (org_id, order_id, product_id, quantity, unit_price)

## ER Diagram
```mermaid
erDiagram
    customers ||--o{ orders : places
    categories ||--o{ products : has
    products ||--o{ order_items : included_in
    orders ||--o{ order_items : contains
    customers {
        string org_id PK
        string customer_id PK
        string name
        string email
        string city
    }
    categories {
        string org_id PK
        string category_id PK
        string name
    }
    products {
        string org_id PK
        string product_id PK
        string category_id FK
        string name
        number price
    }
    orders {
        string org_id PK
        string order_id PK
        string customer_id FK
        date order_date
    }
    order_items {
        string org_id PK
        string order_id PK
        string product_id PK
        int quantity
        number unit_price
    }
    
