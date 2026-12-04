import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import "./widget.css";

type Order = { id: string; customerName: string; status: string; placedAt: string };
type Result = { orders?: Order[]; error?: string };

function OrdersWidget() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [message, setMessage] = useState("Loading orders…");

  useEffect(() => {
    const app = new App({ name: "Stockroom Orders", version: "1.0.0" }, {});
    app.ontoolresult = ({ structuredContent, content }) => {
      const output = (structuredContent ?? parseText(content)) as Result;
      setOrders(output.orders ?? []);
      setMessage(output.error ?? ((output.orders?.length ?? 0) ? "" : "No orders found."));
    };
    void connectWidget(app);
  }, []);

  return <main>
    <h1>Orders</h1>
    {message && <p role="status">{message}</p>}
    {orders.length > 0 && <div className="table-wrap"><table>
      <thead><tr><th>Customer</th><th>Placed</th><th>Status</th><th>Order ID</th></tr></thead>
      <tbody>{orders.map((order) => <tr key={order.id}>
        <td>{order.customerName}</td><td>{new Date(order.placedAt).toLocaleDateString()}</td>
        <td><span className="badge">{order.status}</span></td><td className="id">{order.id}</td>
      </tr>)}</tbody>
    </table></div>}
  </main>;
}

function parseText(content: Array<{ text?: string }> = []): Result {
  try { return JSON.parse(content.find((item) => item.text)?.text ?? "{}"); }
  catch { return { error: "The order result could not be displayed." }; }
}

createRoot(document.getElementById("root")!).render(<OrdersWidget />);
