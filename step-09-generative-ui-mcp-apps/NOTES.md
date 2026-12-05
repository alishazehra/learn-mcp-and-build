# Step 09: Generative UI with MCP Apps

Live MCP server: https://learn-mcp-step-09.step-01-hello-world.workers.dev/mcp

## Project overview

Stockroom's authenticated MCP server serves company-scoped sales data and React widgets in Claude and ChatGPT.

## Features

- **List orders:** shows an orders table.
- **Open order form:** opens a form to select a customer, product and quantity.
- **Create order:** saves a pending order; the form calls this tool on submit.
- **Sales summary:** shows revenue summaries as a chart.

## Testing and fix

Tested in Claude and ChatGPT. Initially the widgets failed to open: Claude failed silently and ChatGPT timed out. The widget build included React's development bundle, making each resource unnecessarily large. Switching to React's production bundle reduced resource size and fixed resource loading.

Verified after the fix: the order form opens and creates an order. The orders table shows two pending orders for Test Customer, both dated December 5, 2026.

## Run and test

From this folder:

```bash
npm install
npm run typecheck
npm run dev
```

Connect the local `/mcp` endpoint in Claude and ChatGPT, then try opening the order form, creating an order, listing orders and viewing a sales summary. Deploy with `npm run deploy` when ready.
