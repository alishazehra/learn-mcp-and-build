# Step 05 - Relational Databases and Normal Forms with Neon
Live MCP URL: https://learn-mcp-step-05.step-01-hello-world.workers.dev/mcp

## What I Built
Step 04 ka server ab Neon Postgres pe chal raha hai. D1 sirf auth ke liye hai.
KV notes tools ko sales data se replace kar diya hai.
Server me 3 read-only tools hain:
- describe_schema
- answer_business_question
- compare_designs

## Database Design - 1NF, 2NF, 3NF Walkthrough

### Starting Point: Flat Spreadsheet - staging.flat_sales
Ek row = ek order line. Har row me customer ka naam, email, city aur product ka naam, category, price repeat ho raha tha.
Problems:
- Update Anomaly: Ek customer ki city ek order me Karachi aur doosre me Lahore thi.
- Insert Anomaly: Naya customer bina order ke add nahi kar sakte the.
- Delete Anomaly: Order delete karne pe customer ka data bhi delete ho jata tha.

### 1NF
Rule: Har cell me sirf ek value ho.
Fix: Ek cell me kai products wali rows ko alag-alag rows me toda.

### 2NF
Rule: Har column poori key pe depend kare, aadhi key pe nahi.
Fix: Customer ka naam sirf order_id pe, product ka naam sirf product_id pe depend karta tha. Isliye alag tables banaye: customers, products, orders, order_items.

### 3NF
Rule: Koi column kisi doosre non-key column pe depend na kare.
Fix: Product ki category ke liye alag categories table banaya.

### Copy On Purpose - unit_price
order_items me unit_price rakha hai, halanki ye 3NF todta hai.
Reason: Agar catalog me price badal jaye, to purani sale ki price nahi badalni chahiye.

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
    