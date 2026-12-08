import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const varsPath = fileURLToPath(new URL("../.dev.vars", import.meta.url));
if (!existsSync(varsPath)) {
  throw new Error("Create the ignored .dev.vars file with local shared and enterprise Hyperdrive connections first.");
}

const vars = readFileSync(varsPath, "utf8");
function readVar(name) {
  return vars.split(/\r?\n/).find((line) => line.startsWith(`${name}=`))
    ?.slice(name.length + 1).trim()
    .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
}

const connections = {
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_SHARED:
    readVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_SHARED"),
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_1:
    readVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_1"),
};
for (const [name, value] of Object.entries(connections)) {
  if (!value) throw new Error(`Add ${name} to the ignored .dev.vars file.`);
}

// Development uses the staging branch, so both local connections, and any
// configured staging host, must agree. This stops a local run from reaching
// production by a copied connection string.
const sharedHost = new URL(connections.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_SHARED).hostname;
const tenantHost = new URL(connections.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_1).hostname;
const stagingHost = readVar("STEP_19_STAGING_NEON_HOST");
if (sharedHost !== tenantHost) {
  throw new Error("Safety stop: both local Hyperdrive connections must use the same Step 19 staging branch host.");
}
if (stagingHost && !stagingHost.startsWith("replace-with-") && sharedHost !== stagingHost) {
  throw new Error("Safety stop: local Hyperdrive connections must use the configured Step 19 staging branch host, never production.");
}

const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const child = spawn(process.execPath, [wrangler, "dev", "--env", "development"], {
  stdio: "inherit",
  env: {
    ...process.env,
    ...connections,
  },
});

child.on("error", (error) => {
  console.error(`Could not start Wrangler: ${error.message}`);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
