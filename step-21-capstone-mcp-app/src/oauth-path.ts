const aliases: Readonly<Record<string, string>> = {
  "/oauth/register": "/oauth2/register",
  "/oauth/authorize": "/oauth2/authorize",
};

/** Preserve older MCP OAuth endpoint paths while metadata advertises canonical OAuth 2 paths. */
export function normalizeOAuthPath(request: Request): Request {
  const url = new URL(request.url);
  const canonicalPath = aliases[url.pathname];
  if (!canonicalPath) return request;
  url.pathname = canonicalPath;
  return new Request(url, request);
}

// Every tool is covered by one of these: read tools need sales:read, write
// tools sales:write, and manager-only tools sales:admin. The role itself is
// still checked from the database on every call; the scope is only the grant.
const requiredSalesScopes = ["sales:read", "sales:write", "sales:admin"] as const;

/**
 * MCP hosts such as Claude may request only `mcp` (plus read and
 * offline_access), but this server's tools need the sales scopes. Add all
 * three to an authorize request so the consent page shows them and the issued
 * token carries them; a staff token with sales:admin still fails the role check.
 */
export function withRequiredSalesScopes(request: Request): Request {
  const url = new URL(request.url);
  if (url.pathname !== "/oauth2/authorize") return request;
  const requested = new Set((url.searchParams.get("scope") ?? "").split(/\s+/).filter(Boolean));
  for (const scope of requiredSalesScopes) requested.add(scope);
  url.searchParams.set("scope", [...requested].join(" "));
  return new Request(url, request);
}
