import { LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/server";
import { mcpAppServerCapabilities } from "./widgets/register.ts";

const allowedOrigins = new Set([
  "https://claude.ai",
  "https://www.claude.ai",
  "https://chatgpt.com",
  "https://chat.openai.com",
]);
const allowedMethods = new Set(["POST", "GET"]);
const allowedHeaders = new Set([
  "accept", "authorization", "content-type", "last-event-id", "mcp-protocol-version", "mcp-session-id",
]);

function corsHeaders(origin: string): Headers {
  return new Headers({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Accept, Authorization, Content-Type, Last-Event-ID, Mcp-Protocol-Version, Mcp-Session-Id",
    "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Protocol-Version, Mcp-Session-Id",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  });
}

export function handleMcpPreflight(request: Request): Response | undefined {
  if (request.method !== "OPTIONS" || new URL(request.url).pathname !== "/mcp") return undefined;
  const origin = request.headers.get("origin") ?? "";
  const method = request.headers.get("access-control-request-method")?.toUpperCase() ?? "";
  const requestedHeaders = (request.headers.get("access-control-request-headers") ?? "")
    .split(",").map((header) => header.trim().toLowerCase()).filter(Boolean);
  if (!allowedOrigins.has(origin) || !allowedMethods.has(method) || requestedHeaders.some((header) => !allowedHeaders.has(header))) {
    return new Response("CORS preflight rejected.", { status: 403 });
  }
  return new Response(null, { status: 200, headers: corsHeaders(origin) });
}

export function isUnauthenticatedMcpHandshake(request: Request): boolean {
  return !request.headers.get("authorization")?.trim();
}

export function addMcpCorsHeaders(request: Request, response: Response): Response {
  if (new URL(request.url).pathname !== "/mcp") return response;
  const origin = request.headers.get("origin");
  if (!origin || !allowedOrigins.has(origin)) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of corsHeaders(origin)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function useRootProtectedResourceChallenge(response: Response, issuer: string): Response {
  if (response.status !== 401) return response;
  const headers = new Headers(response.headers);
  const metadata = `${issuer.replace(/\/$/, "")}/.well-known/oauth-protected-resource`;
  const current = headers.get("www-authenticate");
  headers.set("www-authenticate", current
    ? current.replace(/resource_metadata="[^"]+"/, `resource_metadata="${metadata}"`)
    : `Bearer resource_metadata="${metadata}"`);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** MCP initialization is public protocol negotiation; every operation after it remains authenticated. */
export async function handlePublicMcpHandshake(request: Request): Promise<Response | undefined> {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/mcp") return undefined;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return undefined;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const message = body as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  if (message.jsonrpc !== "2.0") return undefined;
  if (message.method === "notifications/initialized" && message.id === undefined) {
    return new Response(null, { status: 202 });
  }
  if (message.method !== "initialize" || (typeof message.id !== "string" && typeof message.id !== "number")) return undefined;

  const params = message.params && typeof message.params === "object" && !Array.isArray(message.params)
    ? message.params as { protocolVersion?: unknown }
    : {};
  const requestedVersion = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
  const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
    ? requestedVersion
    : LATEST_PROTOCOL_VERSION;
  const result = {
    protocolVersion,
    capabilities: {
      tools: {},
      resources: {},
      ...mcpAppServerCapabilities,
    },
    serverInfo: { name: "learn-mcp-step-19", version: "1.0.0" },
  };
  return Response.json({ jsonrpc: "2.0", id: message.id, result }, {
    status: 200,
    headers: { "MCP-Protocol-Version": protocolVersion },
  });
}
