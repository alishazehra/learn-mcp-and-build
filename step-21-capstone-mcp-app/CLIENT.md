# CLIENT.md

## Client

Small distributors and retailers in Karachi.

Examples met during discovery: **Karachi Wholesale Mart** and **Indus Foods Supply**.

## How they track stock today

- A paper notebook, WhatsApp messages and Excel sheets.
- Stockouts happen every week, and over-ordering is common.
- The manager checks stock by calling the shop.

## Discovery notes (30-minute interview)

- They want to ask in Claude or ChatGPT: "show stock", "what is low", "show purchase orders", and approve a purchase order in chat.
- They do not want new software to learn.
- Five users at most per company.

## Proposal

### In scope

- Multi-tenant MCP server.
- Products, stock, suppliers and purchase-order tools.
- Stock table, purchase-order card and dashboard widgets.
- KV cache.
- CSV import through a Queue.
- Tenant isolation.
- Support in Claude.ai and ChatGPT.

### Out of scope

- Stripe self-serve billing.
- SSO.
- Dedicated enterprise database.
- pgvector search.
- Skills, Tasks and Events.
- A mobile app.

## Price

**PKR 15,000 per month per company**, for up to 5 users, including setup, CSV import and support.

Costs behind it:

| Cost | Amount |
| --- | --- |
| Cloudflare Workers | Free tier, then $5/month |
| Neon | Free tier, then about $19/month |
| Total infrastructure | $0-25/month |

## Demo feedback

The client tried the live demo: show stock, low stock, show purchase orders, and approve the Indus Foods Supply purchase order (PKR 12,300) - approved in one confirmation.

Their feedback: **"Easy, no new app to learn, approve in chat is best."**

## Acceptance tests

In the client's words. All five passed.

| # | Client's test | Expected | Result |
| --- | --- | --- | --- |
| 1 | "Show my stock" | Stock table appears | Passed |
| 2 | "What is low in stock?" | Low-stock list appears | Passed |
| 3 | "Show purchase orders" | Purchase-order card appears | Passed |
| 4 | "Approve Indus PO" | Purchase order becomes approved after one confirmation | Passed |
| 5 | "Other company's stock must not show" | Only my company's data shows | Passed |
