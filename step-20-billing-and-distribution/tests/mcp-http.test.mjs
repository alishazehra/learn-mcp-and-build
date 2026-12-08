import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { addMcpCorsHeaders, handleMcpPreflight, handlePublicMcpHandshake, useRootProtectedResourceChallenge } from "../src/mcp-http.ts";

const url = "https://stockroom.example/mcp";

test("Claude and ChatGPT MCP preflight returns 200 with required CORS headers", () => {
  for (const origin of ["https://claude.ai", "https://chatgpt.com", "https://chat.openai.com"]) {
    const response = handleMcpPreflight(new Request(url, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type,mcp-protocol-version,mcp-session-id",
      },
    }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.match(response.headers.get("access-control-allow-methods"), /POST/);
    assert.match(response.headers.get("access-control-allow-methods"), /GET/);
    assert.match(response.headers.get("access-control-allow-headers"), /Authorization/i);
  }
});

test("MCP preflight rejects untrusted origins and unsupported requested headers", () => {
  const badOrigin = handleMcpPreflight(new Request(url, {
    method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
  }));
  assert.equal(badOrigin.status, 403);
  const badHeader = handleMcpPreflight(new Request(url, {
    method: "OPTIONS", headers: {
      Origin: "https://claude.ai", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-private-header",
    },
  }));
  assert.equal(badHeader.status, 403);
});

test("public handshake helper returns valid protocol negotiation for explicit callers", async () => {
  const request = new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", Origin: "https://claude.ai" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 17, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "claude", version: "1" } },
    }),
  });
  const response = await handlePublicMcpHandshake(request);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("mcp-protocol-version"), "2025-03-26");
  const message = await response.json();
  assert.equal(message.jsonrpc, "2.0");
  assert.equal(message.id, 17);
  assert.equal(message.result.protocolVersion, "2025-03-26");
  assert.equal(message.result.serverInfo.name, "learn-mcp-step-20");
  assert.ok(message.result.capabilities.tools);
  assert.ok(message.result.capabilities.resources);
  assert.ok(message.result.capabilities.extensions);

  const toolCall = new Request(url, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 18, method: "tools/list", params: {} }),
  });
  assert.equal(await handlePublicMcpHandshake(toolCall), undefined);
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.doesNotMatch(index, /handlePublicMcpHandshake\(request\)/);
  assert.match(index, /requiredScopes:\s*\["mcp"\]/);
});

test("every unauthenticated MCP request reaches the auth challenge path", () => {
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /const protectedHandler = requireMcpAuth\(/);
  assert.match(index, /useRootProtectedResourceChallenge\(response, env\.BETTER_AUTH_URL\)/);
  assert.match(index, /withRequiredSalesScopes\(authenticatedRequest\)/);
});

test("unauthenticated MCP challenge points Claude to the root protected-resource metadata and remains exposed to browsers", () => {
  const challenged = useRootProtectedResourceChallenge(new Response("denied", {
    status: 401,
    headers: { "WWW-Authenticate": 'Bearer resource_metadata="https://stockroom.example/.well-known/oauth-protected-resource/mcp", scope="mcp"' },
  }), "https://stockroom.example");
  const cors = addMcpCorsHeaders(new Request(url, { headers: { Origin: "https://claude.ai" } }), challenged);
  assert.equal(cors.headers.get("www-authenticate"), 'Bearer resource_metadata="https://stockroom.example/.well-known/oauth-protected-resource", scope="mcp"');
  assert.match(cors.headers.get("access-control-expose-headers"), /WWW-Authenticate/i);
});

test("initialized notification is acknowledged and CORS headers are added without removing auth challenge", async () => {
  const notification = new Request(url, {
    method: "POST", headers: { "content-type": "application/json", Origin: "https://claude.ai" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  assert.equal((await handlePublicMcpHandshake(notification)).status, 202);
  const protectedResponse = addMcpCorsHeaders(notification, new Response("denied", {
    status: 401, headers: { "WWW-Authenticate": 'Bearer scope="mcp"' },
  }));
  assert.equal(protectedResponse.status, 401);
  assert.equal(protectedResponse.headers.get("www-authenticate"), 'Bearer scope="mcp"');
  assert.equal(protectedResponse.headers.get("access-control-allow-origin"), "https://claude.ai");
});
