import type { TenantEnvelope } from "./tenant";

export const MAX_ORDER_IMPORT_CSV_BYTES = 512 * 1024;
export const MAX_ORDER_IMPORT_ROWS = 5_000;
export const ORDER_IMPORT_ROWS_PER_MESSAGE = 50;

export type OrderImportRow = {
  /** 1-based data-record number; the header and blank lines are excluded. */
  rowNumber: number;
  customerId: string;
  productId: string;
  quantity: string;
};

export type OrderImportBatchMessage = {
  version: 1;
  tenant: TenantEnvelope;
  importId: string;
  batchNumber: number;
  rows: OrderImportRow[];
};

export function parseOrderImportCsv(csv: string): OrderImportRow[] {
  if (new TextEncoder().encode(csv).byteLength > MAX_ORDER_IMPORT_CSV_BYTES) {
    throw new Error("CSV exceeds the 512 KiB size limit.");
  }

  const lines = csv.replace(/\r\n?/g, "\n").split("\n");
  const headerLine = lines.findIndex((line) => line.trim().length > 0);
  if (headerLine < 0) throw new Error("CSV is empty.");

  const parseLine = (line: string, lineNumber: number): string[] => {
    const fields: string[] = [];
    let field = "";
    let quoted = false;
    let closedQuote = false;

    for (let index = 0; index < line.length; index += 1) {
      const character = line[index]!;
      if (quoted) {
        if (character === '"') {
          if (line[index + 1] === '"') {
            field += '"';
            index += 1;
          } else {
            quoted = false;
            closedQuote = true;
          }
        } else {
          field += character;
        }
        continue;
      }

      if (closedQuote) {
        if (character !== ",") throw new Error(`CSV row ${lineNumber} has characters after a quoted field.`);
        fields.push(field);
        field = "";
        closedQuote = false;
        continue;
      }

      if (character === ",") {
        fields.push(field);
        field = "";
      } else if (character === '"') {
        if (field.length !== 0) throw new Error(`CSV row ${lineNumber} has a quote inside an unquoted field.`);
        quoted = true;
      } else {
        field += character;
      }
    }

    if (quoted) throw new Error(`CSV row ${lineNumber} has an unclosed quoted field.`);
    fields.push(field);
    if (fields.some((value) => value.length > 128)) {
      throw new Error(`CSV row ${lineNumber} has a field longer than 128 characters.`);
    }
    return fields;
  };

  const headers = parseLine(lines[headerLine]!, headerLine + 1)
    .map((header, index) => (index === 0 ? header.replace(/^\uFEFF/, "") : header).trim().toLowerCase());
  const requiredHeaders = ["customer_id", "product_id", "quantity"];
  if (headers.length !== requiredHeaders.length ||
      new Set(headers).size !== headers.length ||
      requiredHeaders.some((header) => !headers.includes(header))) {
    throw new Error("CSV header must contain customer_id, product_id, and quantity exactly once.");
  }

  const columns = Object.fromEntries(headers.map((header, index) => [header, index])) as Record<string, number>;
  const rows: OrderImportRow[] = [];
  for (let index = headerLine + 1; index < lines.length; index += 1) {
    if (lines[index]!.trim().length === 0) continue;
    const fields = parseLine(lines[index]!, index + 1);
    if (fields.length !== headers.length) throw new Error(`CSV row ${index + 1} must have three columns.`);
    rows.push({
      rowNumber: rows.length + 1,
      customerId: fields[columns.customer_id]!,
      productId: fields[columns.product_id]!,
      quantity: fields[columns.quantity]!,
    });
    if (rows.length > MAX_ORDER_IMPORT_ROWS) {
      throw new Error(`CSV exceeds the ${MAX_ORDER_IMPORT_ROWS.toLocaleString()} row limit.`);
    }
  }

  if (rows.length === 0) throw new Error("CSV must contain at least one order row.");
  return rows;
}

export function makeOrderImportMessages(
  importId: string,
  tenant: TenantEnvelope,
  rows: OrderImportRow[],
): OrderImportBatchMessage[] {
  const messages: OrderImportBatchMessage[] = [];
  for (let offset = 0; offset < rows.length; offset += ORDER_IMPORT_ROWS_PER_MESSAGE) {
    messages.push({
      version: 1,
      tenant,
      importId,
      batchNumber: messages.length + 1,
      rows: rows.slice(offset, offset + ORDER_IMPORT_ROWS_PER_MESSAGE),
    });
  }
  return messages;
}

export function groupOrderImportMessagesForQueue(
  messages: OrderImportBatchMessage[],
): Array<Array<{ body: OrderImportBatchMessage; contentType: "json" }>> {
  const encoder = new TextEncoder();
  const maxMessageBytes = 120 * 1024;
  const maxBatchBytes = 200 * 1024;
  const maxBatchMessages = 100;
  const groups: Array<Array<{ body: OrderImportBatchMessage; contentType: "json" }>> = [];
  let current: Array<{ body: OrderImportBatchMessage; contentType: "json" }> = [];

  for (const body of messages) {
    const request = { body, contentType: "json" as const };
    if (encoder.encode(JSON.stringify(body)).byteLength > maxMessageBytes) {
      throw new Error("An import message exceeds Cloudflare Queues' per-message size limit.");
    }
    const candidate = [...current, request];
    if (current.length > 0 &&
        (candidate.length > maxBatchMessages || encoder.encode(JSON.stringify(candidate)).byteLength > maxBatchBytes)) {
      groups.push(current);
      current = [request];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) groups.push(current);
  return groups;
}
