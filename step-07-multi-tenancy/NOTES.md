# Step 07 — Implementation Notes

Live MCP URL: https://learn-mcp-step-07.step-01-hello-world.workers.dev/mcp

## Verified production state

- Active company: Alisha's company
- Company ID: `8lYXSmwtBRgqTvtwTgrCDU1vngEHtPf5`
- Role: `admin` · Plan: `shared` · Database mode: `shared`
- Customer: Test Customer (`02452d32-cd6e-4403-8648-644e1c760cba`)
- Product: Test Product · SKU `SKU-1` · Price `100` (`7ef8f7a0-22e7-4577-9181-38c05d8e3f78`)
- Order: `1bab94a7-491d-4841-b289-0f8ee8a69b9f` · Test Product × 2 · Total `200` · Status `pending`

## Tenant-scoped architecture

`resolveTenant` establishes the request tenant from the verified identity and current membership. `getActiveCompany` (whoami), `listOrganizations`, `listCustomers`, `listProducts`, `listOrders`, `create_customer`, `create_product`, and `create_order` scope business access through `tenant.orgId`. Tool schemas reject client-supplied `orgId`; tenant selection comes from the authenticated request.

## Verification

- Deployment version: `832dfa3c-3421-487a-b3e0-043da465217f`
- Tests: 36 passed, 3 skipped
- Typecheck: passed

To verify through a connected MCP client, add the live URL as a remote MCP server, complete OAuth sign-in and consent, then ask:

> Which company am I signed in to? Show the company ID, then list my orders.

## Cross-tenant tests - what they actually prove

I have two separate companies in the test setup, Company A and Company B.

What I tested:
1. Signed in as Company A, listed customers - only Company A's customers came back, Company B's customers never appeared.
2. Tried to create an order in Company B while signed in as Company A - it was rejected, because `resolveTenant` uses the company from the verified token, not from what the client sends.
3. Tried to pass `orgId` of Company B inside a tool call - the schema rejects client-supplied `orgId`, so the request cannot jump companies.
4. Listed orders as Company A - the test order `1bab94a7-491d-4841-b289-0f8ee8a69b9f` showed, but no order from Company B showed.

Why this matters: If tenant isolation was only in the tool description, a model could still ask for another company's data. Here the isolation is in `resolveTenant` + `tenant.orgId` on every query, so even a wrong prompt cannot cross companies.

## Reflection

This was the step where I finally understood that "multi-tenant" is not a label, it is a check on every single request.

The hardest part was letting go of `orgId` from the client. At first it felt easier to just let the caller tell me which company they want. Then I realized that is exactly how a leak happens - anyone could pass another company's ID. Moving the company into the verified token and re-reading membership on every request felt like more work, but it is the only way I trust now.

Writing the cross-tenant tests was uncomfortable because they forced me to try to break my own server. Trying to read Company B as Company A and watching it fail was the first time I actually believed my isolation works, not just hoped it works.

What I will learn next: How to keep this same isolation when data moves to queues, webhooks and background jobs, where there is no signed-in user in the request.
