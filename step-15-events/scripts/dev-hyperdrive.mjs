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
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SHARED_DB:
    readVar("DATABASE_URL") ?? readVar("STEP_15_SHARED_DATABASE_URL"),
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_DB:
    readVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_DB"),
};
for (const [name, value] of Object.entries(connections)) {
  if (!value) throw new Error(`Add ${name.endsWith("SHARED_DB") ? "DATABASE_URL" : name} to the ignored .dev.vars file.`);
}

if (new URL(connections.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SHARED_DB).hostname !==
    new URL(connections.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_DB).hostname) {
  throw new Error("Safety stop: local shared and enterprise Hyperdrive connections must use the configured Step 15 Neon host.");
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
