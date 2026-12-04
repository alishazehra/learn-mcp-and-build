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
