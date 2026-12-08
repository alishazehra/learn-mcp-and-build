import type { KpiFormat, TableCell, TableFormat } from "./contract";

const currency = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export function formatCurrency(value: number): string {
  return currency.format(Number.isFinite(value) ? value : 0);
}

export function formatInteger(value: number): string {
  return integer.format(Number.isFinite(value) ? value : 0);
}

export function formatDecimal(value: number): string {
  return decimal.format(Number.isFinite(value) ? value : 0);
}

export function formatPercent(value: number, signed = false): string {
  const safe = Number.isFinite(value) ? value : 0;
  const text = `${(safe * 100).toFixed(1)}%`;
  return signed && safe > 0 ? `+${text}` : text;
}

export function formatDate(value: TableCell): string {
  if (value === null || value === undefined || value === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function formatKpiValue(value: string | number, format: KpiFormat = "text"): string {
  if (format === "text") return String(value);
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  if (format === "currency") return formatCurrency(number);
  if (format === "integer") return formatInteger(number);
  return formatPercent(number);
}

export function formatCell(value: TableCell, format: TableFormat = "text"): string {
  if (value === null || value === undefined || value === "") return "—";
  if (format === "date") return formatDate(value);
  return formatKpiValue(value, format);
}
