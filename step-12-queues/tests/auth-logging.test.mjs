import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { logMcpAuthentication, withOAuthDiagnostics } from "../src/auth-logging.ts";

test("OAuth diagnostics keep only sanitized routing, status, error codes, and scope names", async () => {
  const events = [];
  const refresh = "refresh-token-never-log";
  const errorDescription = "private-provider-error-never-log";
  const request = new Request("https://stockroom.example/oauth2/token?client_secret=query-secret-never-log", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: "session-cookie-never-log" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refresh,
      scope: "mcp offline_access",
    }),
  });
  const response = await withOAuthDiagnostics(request, async () => Response.json({
    error: "invalid_grant",
    error_description: errorDescription,
    access_token: "access-token-never-log",
    refresh_token: refresh,
    scope: "mcp offline_access",
  }, { status: 400 }), (event) => events.push(event));

  assert.equal(response.status, 400);
  assert.equal(events[0].path, "/oauth2/token");
  assert.equal(events[0].stage, "refresh");
  assert.equal(events[0].grantType, "refresh_token");
  assert.deepEqual(events[0].requestedScopeNames, ["mcp", "offline_access"]);
  assert.deepEqual(events[0].grantedScopeNames, ["mcp", "offline_access"]);
  assert.equal(events[0].oauthErrorCode, "invalid_grant");
  const output = JSON.stringify(events);
  for (const secret of [refresh, errorDescription, "session-cookie-never-log", "access-token-never-log", "query-secret-never-log"]) {
    assert.ok(!output.includes(secret));
  }
});

test("MCP auth diagnostics categorize rejection without logging bearer credentials", () => {
  const events = [];
  const bearer = "bearer-token-never-log";
  logMcpAuthentication(new Request("https://stockroom.example/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}` },
  }), new Response(null, {
    status: 403,
    headers: { "www-authenticate": 'Bearer error="insufficient_scope", scope="mcp"' },
  }), { grantedScopeNames: ["openid"] }, (event) => events.push(event));

  assert.equal(events[0].status, 403);
  assert.equal(events[0].authFailureReason, "required_scope_missing");
  assert.deepEqual(events[0].grantedScopeNames, ["openid"]);
  assert.ok(!JSON.stringify(events).includes(bearer));
});

test("production logging persists safe custom records while suppressing platform request invocation logs", () => {
  const configText = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\uFEFF/, "");
  const config = JSON.parse(configText);
  assert.equal(config.observability.enabled, true);
  assert.equal(config.observability.logs.enabled, true);
  assert.equal(config.observability.logs.persist, true);
  assert.equal(config.observability.logs.invocation_logs, false);
  assert.equal(config.observability.redact_query_string, true);
  assert.equal(config.env.development.observability.enabled, false);

  const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(worker, /withOAuthDiagnostics\(request/);
  assert.match(worker, /logMcpAuthentication\(request, response/);
});
