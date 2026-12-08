import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMcpProtectedRequestHandler } from "@better-auth/mcp";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

test("the production MCP route enforces its mcp scope", () => {
  assert.match(source, /resource: `\$\{env\.BETTER_AUTH_URL\}\/mcp`,\s*issuer: env\.BETTER_AUTH_URL,\s*requiredScopes: \["mcp"\]/);
});

test("MCP auth accepts a correctly scoped token and challenges a token without mcp", async () => {
  const issuer = "https://stockroom.example";
  const audience = `${issuer}/mcp`;
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = "scope-test-key";
  publicJwk.alg = "ES256";
  publicJwk.use = "sig";

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input) === `${issuer}/jwks`) {
      return Response.json({ keys: [publicJwk] });
    }
    return originalFetch(input, init);
  };

  const issueToken = (scope, options = {}) => new SignJWT({ scope, azp: "scope-test-client" })
    .setProtectedHeader({ alg: "ES256", kid: "scope-test-key" })
    .setIssuer(options.issuer ?? issuer)
    .setAudience(options.audience ?? audience)
    .setSubject("scope-test-user")
    .setIssuedAt()
    .setExpirationTime(options.expiration ?? "5m")
    .sign(privateKey);

  try {
    const handler = createMcpProtectedRequestHandler({
      issuer,
      audience,
      jwksUrl: `${issuer}/jwks`,
      requiredScopes: ["mcp"],
    }, async () => new Response("accepted", { status: 200 }));

    const scoped = await handler(new Request(`${issuer}/mcp`, {
      headers: { Authorization: `Bearer ${await issueToken("mcp openid")}` },
    }));
    assert.equal(scoped.status, 200);
    assert.equal(await scoped.text(), "accepted");

    const unscoped = await handler(new Request(`${issuer}/mcp`, {
      headers: { Authorization: `Bearer ${await issueToken("openid profile")}` },
    }));
    assert.equal(unscoped.status, 403);
    assert.match(unscoped.headers.get("www-authenticate") ?? "", /insufficient_scope/);
    assert.match(unscoped.headers.get("www-authenticate") ?? "", /scope="mcp"/);

    for (const invalidToken of [
      await issueToken("mcp", { audience: "https://billing.example/api" }),
      await issueToken("mcp", { issuer: "https://other-issuer.example" }),
      await issueToken("mcp", { expiration: "-1s" }),
    ]) {
      const rejected = await handler(new Request(`${issuer}/mcp`, {
        headers: { Authorization: `Bearer ${invalidToken}` },
      }));
      assert.equal(rejected.status, 401);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
