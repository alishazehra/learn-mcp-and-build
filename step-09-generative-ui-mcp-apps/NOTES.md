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

## Reflection

This step changed how I think about a tool. Before this, a tool just returned text. Now a tool can return a whole UI - a table, a form, a chart - that the user can actually touch.

The hardest part was the silent failure. In Claude the widget just did not open, in ChatGPT it timed out. There was no clear error saying "your bundle is too big". I had to guess, check the build, and realize I was shipping React's development bundle. Switching to the production bundle fixed it, and that taught me that in Generative UI, size is not just performance - if the widget is too heavy, it never loads at all.

What surprised me: the form and the tool have to agree perfectly. If the form sends a customer, product and quantity that the tool does not expect, the order just does not get created. The UI looks nice, but the real work is still the same tenant-scoped `create_order` from Step 7.

What I will learn next: How to make widgets handle errors gracefully - for example, if creating an order fails, show the reason inside the widget instead of leaving the user staring at a blank form.
