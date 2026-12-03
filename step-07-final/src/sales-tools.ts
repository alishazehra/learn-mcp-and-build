import type { TenantIdentity } from "./tenant";
import type { Page, SalesTableName } from "./sales-data";

export type PaginationArgs = { limit?: number; offset?: number };

export type CustomerRecord = {
  id: string;
  name: string;
  email: string;
  city: string;
  createdAt: string;
};

export type ProductRecord = {
  id: string;
  sku: string;
  name: string;
  unitPrice: number;
  createdAt: string;
};

export type OrderRecord = {
  id: string;
  customerId: string;
  customerName: string;
  status: string;
  placedAt: string;
};

export type OrderItemRecord = {
  lineNumber: number;
  productId: string;
  sku: string;
  productName: string;
  quantity: number;
  unitPrice: number;
};

export type DetailedOrder = OrderRecord & {
  items: OrderItemRecord[];
  total: number;
};

export type MemberRecord = {
  userId: string;
  name: string;
  email: string;
  role: string;
  createdAt: number;
};

export type SchemaRecord = {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: "YES" | "NO";
  constraint_types: string | null;
  references_table: string | null;
};

export interface SalesDataStore {
  listCustomers(organizationId: string, page: Page): Promise<CustomerRecord[]>;
  listProducts(organizationId: string, page: Page): Promise<ProductRecord[]>;
  listOrders(organizationId: string, page: Page): Promise<OrderRecord[]>;
  getOrder(organizationId: string, id: string): Promise<DetailedOrder | null>;
  getSchema(table?: SalesTableName): Promise<SchemaRecord[]>;
}

export type ToolReply = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function success<T extends Record<string, unknown>>(summary: string, data: T): ToolReply {
  return {
    content: [{ type: "text", text: summary }],
    structuredContent: data,
  };
}

function failure(message: string): ToolReply {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

function reportFailure(tool: string, error: unknown): ToolReply {
  const errorType = error instanceof Error ? error.name : "UnknownError";
  console.error(JSON.stringify({ event: "mcp_tool_failed", tool, errorType }));
  return failure("The request could not be completed. Please try again.");
}

function pageFrom(args: PaginationArgs): Page {
  return { limit: args.limit ?? 20, offset: args.offset ?? 0 };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function createToolHandlers(
  identity: TenantIdentity,
  sales: SalesDataStore,
  listMembers: (organizationId: string) => Promise<MemberRecord[]>,
) {
  return {
    async listCustomers(args: PaginationArgs): Promise<ToolReply> {
      try {
        const page = pageFrom(args);
        const rows = await sales.listCustomers(identity.organizationId, page);
        const output = { customers: rows, ...page };
        return success(`Found ${rows.length} customers.`, output);
      } catch (error) {
        return reportFailure("list_customers", error);
      }
    },

    async listProducts(args: PaginationArgs): Promise<ToolReply> {
      try {
        const page = pageFrom(args);
        const rows = await sales.listProducts(identity.organizationId, page);
        const output = { products: rows, ...page };
        return success(`Found ${rows.length} products.`, output);
      } catch (error) {
        return reportFailure("list_products", error);
      }
    },

    async listOrders(args: PaginationArgs): Promise<ToolReply> {
      try {
        const page = pageFrom(args);
        const rows = await sales.listOrders(identity.organizationId, page);
        const output = { orders: rows, ...page };
        return success(`Found ${rows.length} orders.`, output);
      } catch (error) {
        return reportFailure("list_orders", error);
      }
    },

    async getOrder(id: string): Promise<ToolReply> {
      if (!isUuid(id)) return failure("id must be a valid order UUID.");
      try {
        const order = await sales.getOrder(identity.organizationId, id);
        if (!order) {
          return failure("That order was not found in your company. Use list_orders to find an order ID.");
        }
        return success("Order details are ready.", { order });
      } catch (error) {
        return reportFailure("get_order", error);
      }
    },

    async getSchema(table?: SalesTableName): Promise<ToolReply> {
      try {
        const rows = await sales.getSchema(table);
        return success(`Found schema metadata for ${rows.length} columns.`, { tables: rows });
      } catch (error) {
        return reportFailure("get_schema", error);
      }
    },

    async listCompanyMembers(): Promise<ToolReply> {
      if (identity.role !== "admin") {
        return failure("This tool is available to company admins only.");
      }
      try {
        const members = await listMembers(identity.organizationId);
        return success(`Found ${members.length} company members.`, { members });
      } catch (error) {
        return reportFailure("list_company_members", error);
      }
    },
  };
}
