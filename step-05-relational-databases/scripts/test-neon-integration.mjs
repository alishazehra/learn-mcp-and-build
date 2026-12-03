import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function parseEnv(contents) {
  const values = {};
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const [, key] = match;
    let value = match[2];
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

async function jsonResponse(response, stage) {
  if (!response.ok) throw new Error(`${stage} failed with HTTP ${response.status}.`);
  return response.json();
}

async function verifyIsolatedTarget(values) {
  const { DATABASE_URL, NEON_API_KEY, NEON_PROJECT_ID, NEON_BRANCH_ID } = values;
  if (!DATABASE_URL || !NEON_API_KEY || !NEON_PROJECT_ID || !NEON_BRANCH_ID) {
    throw new Error("The ignored .env must contain DATABASE_URL, NEON_API_KEY, NEON_PROJECT_ID, and NEON_BRANCH_ID.");
  }
  const headers = { Authorization: `Bearer ${NEON_API_KEY}`, Accept: "application/json" };
  const projectUrl = `https://console.neon.tech/api/v2/projects/${encodeURIComponent(NEON_PROJECT_ID)}`;
  const branchResponse = await fetch(`${projectUrl}/branches/${encodeURIComponent(NEON_BRANCH_ID)}`, { headers });
  const branchPayload = await jsonResponse(branchResponse, "Neon branch identity lookup");
  const branch = branchPayload.branch ?? branchPayload;
  if (branch.name !== "step-05-clean-testing" && !/^step-05-test-[a-z0-9-]+$/i.test(branch.name ?? "")) {
    throw new Error("Refusing integration tests: target is not a dedicated Step 05 test branch.");
  }
  if (branch.primary || branch.default || branch.is_primary) {
    throw new Error("Refusing integration tests on a default or primary Neon branch.");
  }

  const branchesPayload = await jsonResponse(await fetch(`${projectUrl}/branches`, { headers }), "Neon parent lookup");
  const branches = branchesPayload.branches ?? [];
  const parent = branches.find(({ id }) => id === branch.parent_id);
  if (!parent || parent.name !== "production") {
    throw new Error("Refusing integration tests: the test branch must have production as its parent.");
  }

  const endpointPayload = await jsonResponse(
    await fetch(`${projectUrl}/endpoints?branch_id=${encodeURIComponent(branch.id)}`, { headers }),
    "Neon endpoint lookup",
  );
  const connectionHost = new URL(DATABASE_URL).hostname.replace(/-pooler(?=\.)/, "");
  const endpointMatches = (endpointPayload.endpoints ?? []).some((endpoint) =>
    endpoint.branch_id === branch.id && endpoint.host === connectionHost,
  );
  if (!endpointMatches) throw new Error("Refusing integration tests: DATABASE_URL does not match the verified test branch endpoint.");
  return branch;
}

function run(command, args, env, label) {
  const result = spawnSync(command, args, { encoding: "utf8", env, windowsHide: true });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) {
    const redacted = output.replace(/postgres(?:ql)?:\/\/[^\s@]+@/gi, "postgresql://[redacted]@");
    if (redacted.trim()) process.stderr.write(redacted);
    throw new Error(`${label} failed with exit code ${result.status ?? "unknown"}.`);
  }
  if (output.trim()) process.stdout.write(output);
}

export async function main() {
  const values = parseEnv(await readFile(".env", "utf8"));
  const branch = await verifyIsolatedTarget(values);
  console.log(`Verified isolated Neon test branch: ${branch.name} (${branch.id}); parent production.`);

  const baseEnv = { ...process.env, DATABASE_URL: values.DATABASE_URL };
  run(process.execPath, ["scripts/migrate-neon.mjs"], baseEnv, "Neon migration precheck");

  run(process.execPath, ["--test", "tests/integration.test.mjs"], {
    ...baseEnv,
    STEP05_TEST_DATABASE_URL: values.DATABASE_URL,
  }, "Neon integration tests");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Neon integration verification failed.");
    process.exitCode = 1;
  });
}
