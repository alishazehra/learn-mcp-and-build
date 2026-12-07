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
