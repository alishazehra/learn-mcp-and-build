import { App } from "@modelcontextprotocol/ext-apps";
import React, { FormEvent, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import "./widget.css";

type Choice = { id: string; name: string; sku?: string; unitPrice?: number };
type ToolResult = { structuredContent?: Record<string, unknown>; content?: Array<{ text?: string }>; isError?: boolean };

function resultData(result: ToolResult): Record<string, unknown> {
  if (result.structuredContent) return result.structuredContent;
  try { return JSON.parse(result.content?.find((item) => item.text)?.text ?? "{}"); }
  catch { return { error: "The server returned an unreadable result." }; }
}

function OrderForm() {
  const [app] = useState(() => new App({ name: "Stockroom Order Form", version: "1.0.0" }, {}));
  const [customers, setCustomers] = useState<Choice[]>([]);
  const [products, setProducts] = useState<Choice[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("Loading this company's catalog…");

  useEffect(() => {
    let current = true;
    void connectWidget(app).then(async () => {
      const [customerResult, productResult] = await Promise.all([
        app.callServerTool({ name: "list_customers", arguments: { limit: 100, offset: 0 } }),
        app.callServerTool({ name: "list_products", arguments: { limit: 100, offset: 0 } }),
      ]) as ToolResult[];
      const customerData = resultData(customerResult);
      const productData = resultData(productResult);
      if (!current) return;
      const nextCustomers = (customerData.customers ?? []) as Choice[];
      const nextProducts = (productData.products ?? []) as Choice[];
      setCustomers(nextCustomers);
      setProducts(nextProducts);
      setCustomerId(nextCustomers[0]?.id ?? "");
      setProductId(nextProducts[0]?.id ?? "");
      setMessage(customerData.error ?? productData.error ?? (nextCustomers.length && nextProducts.length
        ? "Prices are taken from the current catalog when you submit."
        : "Add a customer and product before creating an order."));
    }).catch(() => setMessage("Could not load this company's customers and products."));
    return () => { current = false; };
  }, [app]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!customerId || !productId) return;
    setBusy(true);
    setMessage("Creating order…");
    try {
      const response = await app.callServerTool({
        name: "create_order",
        arguments: { customerId, items: [{ productId, quantity }] },
      }) as ToolResult;
      const output = resultData(response);
      if (response.isError || output.error) {
        setMessage(String(output.error ?? "The order could not be created."));
      } else {
        const order = output.order as { id?: string; status?: string } | undefined;
        setMessage(`Order created${order?.id ? ` · ${order.id}` : ""}${order?.status ? ` · ${order.status}` : ""}.`);
        app.sendMessage({ role: "user", content: [{ type: "text", text: `The order form created order ${order?.id ?? "successfully"}.` }] });
      }
    } catch {
      setMessage("Could not create the order. Check the details and retry.");
    } finally {
      setBusy(false);
    }
  }

  return <main>
    <h1>New order</h1>
    <form onSubmit={submit}>
      <label>Customer<select value={customerId} onChange={(event) => setCustomerId(event.target.value)} required>
        {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
      </select></label>
      <label>Product<select value={productId} onChange={(event) => setProductId(event.target.value)} required>
        {products.map((product) => <option key={product.id} value={product.id}>{product.name} · {product.sku} · {Number(product.unitPrice).toFixed(2)}</option>)}
      </select></label>
      <label>Quantity<input type="number" min="1" max="100000" value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} required /></label>
      <button type="submit" disabled={busy || !customerId || !productId}>{busy ? "Saving…" : "Create pending order"}</button>
    </form>
    <p role="status" aria-live="polite">{message}</p>
  </main>;
}

createRoot(document.getElementById("root")!).render(<OrderForm />);
