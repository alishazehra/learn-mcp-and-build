import { App } from "@modelcontextprotocol/ext-apps";
import React, { FormEvent, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import { WidgetFrame } from "./frame";
import "./widget.css";

type Choice = { id: string; name: string; sku?: string; unitPrice?: number };
type ToolResult = {
  structuredContent?: Record<string, any>;
  content?: Array<{ text?: string }>;
  isError?: boolean;
  resultType?: string;
  requestState?: string;
};

const view = { kind: "form" as const, title: "Reorder stock" };

function dataOf(result: ToolResult): Record<string, any> {
  if (result.structuredContent) return result.structuredContent;
  const text = result.content?.find((item) => item.text)?.text;
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { error: text }; }
}

function ReorderForm() {
  const [app] = useState(() => new App({ name: "Reorder form", version: "1.0.0" }, {}));
  const [products, setProducts] = useState<Choice[]>([]);
  const [suppliers, setSuppliers] = useState<Choice[]>([]);
  const [productId, setProductId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [quantity, setQuantity] = useState(10);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState("Loading products and suppliers…");

  useEffect(() => {
    let current = true;
    void connectWidget(app).then(async () => {
      const [productResult, supplierResult] = await Promise.all([
        app.callServerTool({ name: "list_products", arguments: { limit: 100, offset: 0 } }),
        app.callServerTool({ name: "list_suppliers", arguments: { limit: 100, offset: 0 } }),
      ]) as ToolResult[];
      if (!current) return;
      const nextProducts = (dataOf(productResult).products ?? []) as Choice[];
      const nextSuppliers = (dataOf(supplierResult).suppliers ?? []) as Choice[];
      setProducts(nextProducts);
      setSuppliers(nextSuppliers);
      setProductId(nextProducts[0]?.id ?? "");
      setSupplierId(nextSuppliers[0]?.id ?? "");
      setMessage(nextProducts.length && nextSuppliers.length
        ? "The total is checked by the server; orders above $500 wait for a manager."
        : "Add products and suppliers before reordering.");
    }).catch((error) => setMessage(`Could not load the catalog: ${error instanceof Error ? error.message : String(error)}`));
    return () => { current = false; };
  }, [app]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const product = products.find((item) => item.id === productId);
    if (!product || !supplierId) return;
    setBusy(true);
    setMessage("Creating the purchase order…");
    try {
      const response = await app.callServerTool({
        name: "create_purchase_order",
        arguments: {
          supplierId,
          items: [{ productId, quantity, unitCost: Number(product.unitPrice ?? 0) }],
        },
      }) as ToolResult;
      const output = dataOf(response);
      setMessage(output.error ?? output.message ?? "Purchase order created.");
    } catch (error) {
      setMessage(`Could not create the purchase order: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  const product = products.find((item) => item.id === productId);
  return <WidgetFrame view={view} message={message}>
    <form onSubmit={submit}>
      <label>Product
        <select value={productId} onChange={(event) => setProductId(event.target.value)} required>
          {products.map((item) => <option key={item.id} value={item.id}>{item.name}{item.sku ? ` · ${item.sku}` : ""}</option>)}
        </select>
      </label>
      <label>Supplier
        <select value={supplierId} onChange={(event) => setSupplierId(event.target.value)} required>
          {suppliers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label>Quantity
        <input type="number" min="1" max="100000" value={quantity} onChange={(event) => setQuantity(Number(event.target.value))} required />
      </label>
      <p className="widget-hint">Estimated total: ${(Number(product?.unitPrice ?? 0) * quantity).toFixed(2)}</p>
      <button type="submit" disabled={busy || !productId || !supplierId}>{busy ? "Saving…" : "Create purchase order"}</button>
    </form>
  </WidgetFrame>;
}

createRoot(document.getElementById("root")!).render(<ReorderForm />);
