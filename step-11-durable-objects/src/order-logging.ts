type PersistenceError = {
  code?: unknown;
  table?: unknown;
  column?: unknown;
  constraint?: unknown;
};

type SafeOrderLog = (record: Record<string, string>) => void;

function safeIdentifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z_][a-z0-9_]{0,62}$/i.test(value) ? value : undefined;
}

export function logOrderPersistenceFailure(error: unknown, log: SafeOrderLog = (record) => console.error(record)): void {
  const details = error as PersistenceError | null;
  const code = typeof details?.code === "string" && /^[0-9A-Z]{5}$/.test(details.code)
    ? details.code
    : "unknown";
  log({
    event: "submit_draft_order_persistence_failed",
    code,
    ...(safeIdentifier(details?.table) ? { table: safeIdentifier(details?.table)! } : {}),
    ...(safeIdentifier(details?.column) ? { column: safeIdentifier(details?.column)! } : {}),
    ...(safeIdentifier(details?.constraint) ? { constraint: safeIdentifier(details?.constraint)! } : {}),
  });
}
