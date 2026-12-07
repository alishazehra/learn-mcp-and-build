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

const requiredSalesScopes = ["sales:read", "sales:write"] as const;

/**
 * MCP hosts such as Claude may request only `mcp` (plus read and
 * offline_access), but this server's write tools need sales:write. Add the
 * sales scopes to an authorize request so the consent page shows them and the
 * issued token carries them.
 */
export function withRequiredSalesScopes(request: Request): Request {
  const url = new URL(request.url);
  if (url.pathname !== "/oauth2/authorize") return request;
  const requested = new Set((url.searchParams.get("scope") ?? "").split(/\s+/).filter(Boolean));
  for (const scope of requiredSalesScopes) requested.add(scope);
  url.searchParams.set("scope", [...requested].join(" "));
  return new Request(url, request);
}
