import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth } from "../src/auth.ts";
import { withOAuthDiagnostics } from "../src/auth-logging.ts";
import { withRequiredSalesScopes } from "../src/oauth-path.ts";

const issuer = "https://stockroom.test";
const resource = `${issuer}/mcp`;
const redirectUri = "https://client.example/callback";
const testSecret = "test-only-oauth-secret-at-least-32-bytes-long";

function fakeMembershipDatabase() {
  const memberships = new Set();
  return {
    memberships,
    prepare(sql) {
      let values = [];
      return {
        bind(...bound) {
          values = bound;
          return {
            async first() {
              if (sql.includes("SELECT id FROM organization WHERE slug")) return null;
              if (sql.includes("SELECT 1 AS active FROM member")) {
                return memberships.has(`${values[0]}:${values[1]}`) ? { active: 1 } : null;
              }
              return null;
            },
            async all() {
              if (sql.includes("SELECT organization.id FROM organization JOIN member")) {
                return { results: [...memberships].map((entry) => ({ id: entry.split(":")[1] })) };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
}

function request(path, { method = "GET", headers = {}, body } = {}) {
  return new Request(`${issuer}${path}`, { method, headers, body });
}

async function traced(auth, input, events) {
  return withOAuthDiagnostics(input, (next) => auth.handler(next), (record) => events.push(record));
}

test("Claude CIMD authorization, consent, code exchange, and MCP bearer verification work end to end", async (t) => {
  const authDatabase = fakeMembershipDatabase();
  const env = { AUTH_DB: authDatabase, BETTER_AUTH_SECRET: testSecret, BETTER_AUTH_URL: issuer };
  const auth = createAuth(env, { database: undefined });
  const events = [];
  const clientId = "https://claude.ai/oauth/mcp-oauth-client-metadata";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === clientId) {
      return Response.json({
        client_id: clientId,
        client_name: "Claude",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    }
    return originalFetch(input, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const resourceMetadataResponse = await auth.handler(request("/.well-known/oauth-protected-resource/mcp"));
  assert.equal(resourceMetadataResponse.status, 200);
  const resourceMetadata = await resourceMetadataResponse.json();
  assert.equal(resourceMetadata.resource, resource);
  assert.deepEqual(resourceMetadata.authorization_servers, [issuer]);
  assert.ok(resourceMetadata.scopes_supported.includes("mcp"));
  assert.ok(!resourceMetadata.scopes_supported.includes("openid"));
  assert.ok(!resourceMetadata.scopes_supported.includes("offline_access"));

  const authorizationMetadataResponse = await auth.handler(request("/.well-known/oauth-authorization-server"));
  assert.equal(authorizationMetadataResponse.status, 200);
  const authorizationMetadata = await authorizationMetadataResponse.json();
  assert.equal(authorizationMetadata.issuer, issuer);
  assert.equal(authorizationMetadata.authorization_endpoint, `${issuer}/oauth2/authorize`);
  assert.equal(authorizationMetadata.token_endpoint, `${issuer}/oauth2/token`);
  assert.ok(authorizationMetadata.scopes_supported.includes("mcp"));
  assert.ok(authorizationMetadata.scopes_supported.includes("offline_access"));
  assert.equal(authorizationMetadata.client_id_metadata_document_supported, true);
  assert.ok(authorizationMetadata.token_endpoint_auth_methods_supported.includes("none"));

  const signup = await traced(auth, request("/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Test User", email: "oauth-flow@example.test", password: "temporary-test-password" }),
  }), events);
  assert.equal(signup.status, 200);
  const sessionCookie = signup.headers.get("set-cookie")?.split(";")[0];
  assert.ok(sessionCookie, "sign-up should create an authenticated browser session");

  const organizationList = await auth.handler(request("/organization/list", { headers: { cookie: sessionCookie } }));
  assert.equal(organizationList.status, 200);
  const organizations = await organizationList.json();
  assert.ok(Array.isArray(organizations) && organizations.length > 0);
  const organizationId = organizations[0].id;
  const sessionResponse = await auth.handler(request("/get-session", { headers: { cookie: sessionCookie } }));
  const session = await sessionResponse.json();
  const userId = session.user?.id;
  assert.ok(userId);
  authDatabase.memberships.add(`${userId}:${organizationId}`);

  const activeCompany = await auth.handler(request("/organization/set-active", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sessionCookie, origin: issuer },
    body: JSON.stringify({ organizationId }),
  }));
  assert.equal(activeCompany.status, 200, `active company status ${activeCompany.status}; code ${(await activeCompany.clone().json()).code ?? "unknown"}`);

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("base64url");
  const authorizeQuery = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "openid profile email mcp offline_access sales:read sales:write sales:admin",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  });
  const authorization = await traced(auth, request(`/oauth2/authorize?${authorizeQuery}`, {
    headers: { cookie: sessionCookie },
  }), events);
  assert.equal(authorization.status, 302);
  const consentUrl = new URL(authorization.headers.get("location"), issuer);
  assert.equal(consentUrl.pathname, "/consent");
  const requestedScopes = "openid profile email mcp offline_access sales:read sales:write sales:admin";
  assert.equal(consentUrl.searchParams.get("scope"), requestedScopes);
  assert.match(readFileSync(new URL("../src/auth-pages.ts", import.meta.url), "utf8"), /query\.get\('scope'\)[\s\S]*scopeList\.append/);

  const consent = await traced(auth, request("/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sessionCookie, origin: issuer },
    body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1) }),
  }), events);
  assert.equal(consent.status, 200);
  const consentResult = await consent.json();
  const callback = new URL(consentResult.url, issuer);
  assert.equal(callback.origin + callback.pathname, redirectUri);
  assert.equal(callback.origin, new URL(redirectUri).origin);
  assert.equal(callback.searchParams.get("state"), state);
  assert.equal(callback.searchParams.get("iss"), issuer);
  const code = callback.searchParams.get("code");
  assert.ok(code);

  const tokenForm = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource,
  });
  const tokenResponse = await traced(auth, request("/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: tokenForm,
  }), events);
  assert.equal(tokenResponse.status, 200);
  const tokens = await tokenResponse.json();
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.scope, requestedScopes);
  assert.ok(tokens.access_token);
  const tokenClaims = JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64url").toString());
  assert.equal(tokenClaims.scope, requestedScopes);
  assert.ok(tokens.refresh_token, "offline_access should enable a refresh token");
  const tokenHeader = JSON.parse(Buffer.from(tokens.access_token.split(".")[0], "base64url").toString());
  assert.equal(tokenHeader.alg, "ES256");
  const keySetResponse = await auth.handler(request("/jwks"));
  assert.equal(keySetResponse.status, 200);
  const keySet = await keySetResponse.json();
  assert.ok(keySet.keys.some((key) => key.kid === tokenHeader.kid && key.alg === "ES256"));

  const refreshForm = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: tokens.refresh_token,
    resource,
  });
  const refreshResponse = await traced(auth, request("/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: refreshForm,
  }), events);
  assert.equal(refreshResponse.status, 200);
  const refreshedTokens = await refreshResponse.json();
  assert.equal(refreshedTokens.token_type, "Bearer");
  assert.match(refreshedTokens.scope, /\bmcp\b/);
  assert.ok(refreshedTokens.access_token);
  assert.ok(refreshedTokens.refresh_token);

  let verifiedReferenceId;
  const protectedMcp = requireMcpAuth(auth, async (_request, claims) => {
    verifiedReferenceId = claims.reference_id;
    return Response.json({ accepted: true });
  }, { resource, requiredScopes: ["mcp"] });
  const unauthenticatedMcp = await protectedMcp(request("/mcp", { method: "POST" }));
  assert.equal(unauthenticatedMcp.status, 401);
  assert.match(
    unauthenticatedMcp.headers.get("www-authenticate") ?? "",
    /resource_metadata="https:\/\/stockroom\.test\/.well-known\/oauth-protected-resource\/mcp"/,
  );
  const mcpResponse = await protectedMcp(request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${refreshedTokens.access_token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  }));
  assert.equal(mcpResponse.status, 200);
  assert.equal(verifiedReferenceId, organizationId);

  const safeLogs = JSON.stringify(events);
  for (const secret of [testSecret, sessionCookie, code, verifier, tokens.access_token, tokens.refresh_token, refreshedTokens.access_token, refreshedTokens.refresh_token]) {
    assert.ok(!safeLogs.includes(secret), "diagnostics must not include credentials, codes, or tokens");
  }
  const authEvents = events.filter((event) => event.event === "oauth_request");
  assert.ok(authEvents.some((event) => event.stage === "authorize" && event.requestedScopeNames.includes("mcp")));
  assert.ok(authEvents.some((event) => event.stage === "consent" && event.requestedScopeNames.includes("mcp")));
  assert.ok(authEvents.some((event) => event.stage === "token_exchange" && event.grantedScopeNames.includes("mcp")));
  assert.ok(authEvents.some((event) => event.stage === "refresh" && event.grantType === "refresh_token" && event.grantedScopeNames.includes("mcp")));
});

test("authorize upgrades a read-only MCP request to the sales write scopes", async (t) => {
  const authDatabase = fakeMembershipDatabase();
  const env = { AUTH_DB: authDatabase, BETTER_AUTH_SECRET: testSecret, BETTER_AUTH_URL: issuer };
  const auth = createAuth(env, { database: undefined });
  const clientId = "https://claude.ai/oauth/mcp-oauth-client-metadata";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === clientId) {
      return Response.json({
        client_id: clientId,
        client_name: "Claude",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    }
    return originalFetch(input, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const signup = await auth.handler(request("/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Scope User", email: "scope-upgrade@example.test", password: "temporary-test-password" }),
  }));
  assert.equal(signup.status, 200);
  const sessionCookie = signup.headers.get("set-cookie")?.split(";")[0];
  const organizationList = await (await auth.handler(request("/organization/list", { headers: { cookie: sessionCookie } }))).json();
  const organizationId = organizationList[0].id;
  const session = await (await auth.handler(request("/get-session", { headers: { cookie: sessionCookie } }))).json();
  authDatabase.memberships.add(`${session.user.id}:${organizationId}`);
  assert.equal((await auth.handler(request("/organization/set-active", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sessionCookie, origin: issuer },
    body: JSON.stringify({ organizationId }),
  }))).status, 200);

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorizeQuery = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    // What Claude actually asks for: no write scope.
    scope: "mcp sales:read offline_access",
    state: randomBytes(16).toString("base64url"),
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  });
  const authorization = await auth.handler(withRequiredSalesScopes(
    request(`/oauth2/authorize?${authorizeQuery}`, { headers: { cookie: sessionCookie } }),
  ));
  assert.equal(authorization.status, 302);
  const consentUrl = new URL(authorization.headers.get("location"), issuer);
  const upgraded = new Set((consentUrl.searchParams.get("scope") ?? "").split(" "));
  assert.ok(upgraded.has("sales:read"));
  assert.ok(upgraded.has("sales:write"), "the consent screen must offer sales:write");

  const consent = await auth.handler(request("/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sessionCookie, origin: issuer },
    body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1) }),
  }));
  assert.equal(consent.status, 200);
  const code = new URL((await consent.json()).url, issuer).searchParams.get("code");
  assert.ok(code);

  const tokenResponse = await auth.handler(request("/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource,
    }),
  }));
  assert.equal(tokenResponse.status, 200);
  const tokens = await tokenResponse.json();
  const claims = JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64url").toString());
  const tokenScopes = new Set(String(claims.scope).split(" "));
  assert.ok(tokenScopes.has("sales:read"));
  assert.ok(tokenScopes.has("sales:write"), "the issued MCP token must carry sales:write");
});
