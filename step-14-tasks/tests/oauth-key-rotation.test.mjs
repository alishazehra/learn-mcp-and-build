import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const authSource = readFileSync(new URL("../src/auth.ts", import.meta.url), "utf8");
const rotationMigration = readFileSync(
  new URL("../migrations/0003_rotate_oauth_signing_key.sql", import.meta.url),
  "utf8",
);

test("OAuth key rotation expires stale ES256 keys without deleting verification keys", () => {
  assert.match(authSource, /resources:\s*\[\{\s*identifier:\s*resource\s*\}\]/);
  assert.doesNotMatch(authSource, /resources:\s*\[\{\s*identifier:\s*resource,\s*signingAlgorithm:/);
  assert.match(authSource, /expiresAt:\s*key\.expiresAt\s*==\s*null\s*\?\s*undefined\s*:\s*asDate\(key\.expiresAt\)/);
  assert.match(rotationMigration, /UPDATE\s+"oauthResource"[\s\S]*SET\s+"signingAlgorithm"\s*=\s*NULL[\s\S]*WHERE\s+"signingAlgorithm"\s*=\s*'ES256'/i);
  assert.match(rotationMigration, /UPDATE\s+"jwks"[\s\S]*SET\s+"expiresAt"\s*=\s*CAST\(unixepoch\('subsecond'\)\s*\*\s*1000\s+AS\s+INTEGER\)\s*-\s*1000[\s\S]*WHERE\s+"alg"\s*=\s*'ES256'/i);
  assert.doesNotMatch(rotationMigration, /DELETE\s+FROM\s+"?jwks"?/i);
});
