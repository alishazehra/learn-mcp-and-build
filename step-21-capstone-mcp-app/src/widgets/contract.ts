// Shared contract for every MCP Apps widget. The server sends one of these
// payloads with a tool result, and the widget renders it without guessing.
export type WidgetKind = "kpi" | "table" | "chart" | "form" | "report";

export type WidgetPeriod = { label: string; from?: string; to?: string };

export type WidgetView = {
  kind: WidgetKind;
  title: string;
  subtitle?: string;
  period?: WidgetPeriod;
};

export type KpiFormat = "currency" | "integer" | "percent" | "text";

export type KpiItem = {
  id?: string;
  label: string;
  value: number | string;
  format?: KpiFormat;
  /** A fraction such as 0.12 for a 12% change. */
  change?: number | null;
  changeLabel?: string;
  tone?: "neutral" | "good" | "warn";
};

export type KpiHighlight = { label: string; value: string };

export type TableFormat = KpiFormat | "date";

export type TableColumn = {
  key: string;
  label: string;
  format?: TableFormat;
  align?: "start" | "end";
};

export type TableCell = string | number | null | undefined;
export type TableRow = Record<string, TableCell>;

export type ChartPoint = {
  label: string;
  value: number;
  /** Optional second value, such as the order count behind a revenue bar. */
  secondary?: number | null;
  secondaryLabel?: string;
};

export type WidgetPayload = {
  view?: Partial<WidgetView>;
  error?: string | null;
  untrustedBusinessDataNotice?: string;
  message?: string;
};

export type WidgetToolResult = {
  structuredContent?: unknown;
  content?: Array<{ type?: string; text?: string }>;
  isError?: boolean;
};

export function contentText(content: WidgetToolResult["content"]): string | undefined {
  return content?.find((item) => typeof item?.text === "string")?.text;
}

/**
 * Reads structuredContent (or the JSON text fallback) and fills in the view
 * metadata a widget needs. Old tool results without `view` still render.
 */
export function parseWidgetResult<T extends WidgetPayload>(
  result: WidgetToolResult,
  fallback: Pick<WidgetView, "kind" | "title">,
): T & { view: WidgetView } {
  let raw: Record<string, unknown> = {};
  if (result.structuredContent && typeof result.structuredContent === "object") {
    raw = result.structuredContent as Record<string, unknown>;
  } else {
    const text = contentText(result.content);
    if (text) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
      } catch {
        raw = { error: text };
      }
    }
  }

  const candidate = raw.view && typeof raw.view === "object"
    ? raw.view as Partial<WidgetView>
    : {};
  const period = candidate.period && typeof candidate.period.label === "string"
    ? candidate.period
    : undefined;

  return {
    ...(raw as T),
    view: {
      kind: candidate.kind ?? fallback.kind,
      title: candidate.title ?? fallback.title,
      ...(candidate.subtitle ? { subtitle: candidate.subtitle } : {}),
      ...(period ? { period } : {}),
    },
  };
}
