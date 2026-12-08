import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeOAuthPath } from "../src/oauth-path.ts";

test("OAuth compatibility aliases preserve method, query and JSON body", async () => {
  const registration = new Request("https://stockroom.example/oauth/register?source=claude", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] }),
  });
  const normalizedRegistration = normalizeOAuthPath(registration);
  assert.equal(new URL(normalizedRegistration.url).pathname, "/oauth2/register");
  assert.equal(new URL(normalizedRegistration.url).searchParams.get("source"), "claude");
  assert.equal(normalizedRegistration.method, "POST");
  assert.deepEqual(await normalizedRegistration.json(), { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });

  const authorization = normalizeOAuthPath(new Request("https://stockroom.example/oauth/authorize?client_id=abc&response_type=code"));
  assert.equal(new URL(authorization.url).pathname, "/oauth2/authorize");
  assert.equal(new URL(authorization.url).searchParams.get("client_id"), "abc");
  assert.equal(normalizeOAuthPath(new Request("https://stockroom.example/oauth2/token")).url,
    "https://stockroom.example/oauth2/token");
});
